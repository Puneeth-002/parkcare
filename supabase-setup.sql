-- Run this in Supabase SQL Editor after creating a project.
-- Complaint details are public; contact emails are kept in a separate admin-only table.
create table if not exists public.complaints (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 70),
  park text not null check (char_length(park) between 1 and 120),
  location text not null default '',
  category text not null check (category in ('Pathways','Playground','Greenery','Cleanliness','Facilities','Other')),
  description text not null check (char_length(description) between 1 and 500),
  status text not null default 'Open' check (status in ('Open','In progress','Resolved')),
  photo_path text,
  resolved_photo_path text,
  latitude double precision,
  longitude double precision,
  geo_accuracy double precision,
  photo_captured_at timestamptz,
  resolved_latitude double precision,
  resolved_longitude double precision,
  resolved_geo_accuracy double precision,
  resolved_location_name text,
  resolved_photo_captured_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.complaints add column if not exists photo_path text;
alter table public.complaints add column if not exists resolved_photo_path text;
alter table public.complaints add column if not exists latitude double precision;
alter table public.complaints add column if not exists longitude double precision;
alter table public.complaints add column if not exists geo_accuracy double precision;
alter table public.complaints add column if not exists photo_captured_at timestamptz;
alter table public.complaints add column if not exists resolved_latitude double precision;
alter table public.complaints add column if not exists resolved_longitude double precision;
alter table public.complaints add column if not exists resolved_geo_accuracy double precision;
alter table public.complaints add column if not exists resolved_location_name text;
alter table public.complaints add column if not exists resolved_photo_captured_at timestamptz;

create table if not exists public.complaint_contacts (
  complaint_id uuid primary key references public.complaints(id) on delete cascade,
  email text not null check (char_length(email) <= 254),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users where user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

create or replace function public.attach_complaint_photo(target_complaint_id uuid, target_photo_path text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if target_photo_path !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    raise exception 'Invalid photo path';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'complaint-photos' and name = target_photo_path) then
    raise exception 'Photo upload not found';
  end if;
  update public.complaints
     set photo_path = target_photo_path
   where id = target_complaint_id and photo_path is null;
  if not found then
    raise exception 'Complaint not found or already has a photo';
  end if;
end;
$$;
revoke all on function public.attach_complaint_photo(uuid, text) from public;
grant execute on function public.attach_complaint_photo(uuid, text) to anon, authenticated;

alter table public.complaints enable row level security;
alter table public.complaint_contacts enable row level security;
alter table public.admin_users enable row level security;

revoke all on public.complaints, public.complaint_contacts, public.admin_users from anon, authenticated;
grant select, insert on public.complaints to anon, authenticated;
grant update, delete on public.complaints to authenticated;
grant insert on public.complaint_contacts to anon, authenticated;
grant select on public.complaint_contacts to authenticated;

drop policy if exists "Anyone can read public complaint details" on public.complaints;
create policy "Anyone can read public complaint details"
  on public.complaints for select to anon, authenticated using (true);
drop policy if exists "Anyone can submit a complaint" on public.complaints;
create policy "Anyone can submit a complaint"
  on public.complaints for insert to anon, authenticated with check (true);
drop policy if exists "Admins can update complaints" on public.complaints;
create policy "Admins can update complaints"
  on public.complaints for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists "Admins can delete complaints" on public.complaints;
create policy "Admins can delete complaints"
  on public.complaints for delete to authenticated
  using (
    (select public.is_admin())
    and status = 'Resolved'
    and resolved_photo_path is not null
    and char_length(resolved_photo_path) > 0
  );

-- Use the same matching rules for resolution and deletion.
create or replace function public.complaints_match(c public.complaints, target public.complaints)
returns boolean
language sql immutable
set search_path = ''
as $$
  select c.id = target.id or (
    c.category = target.category
    and btrim(regexp_replace(lower(c.park), '[^[:alnum:]]+', ' ', 'g'))
        = btrim(regexp_replace(lower(target.park), '[^[:alnum:]]+', ' ', 'g'))
    and case
      when c.latitude between -90 and 90 and c.longitude between -180 and 180
       and target.latitude between -90 and 90 and target.longitude between -180 and 180
      then
        -- Match the app's existing 150 metre threshold for nearby reports.
        2 * 6371000 * asin(sqrt(least(1.0,
          power(sin(radians(c.latitude - target.latitude) / 2), 2)
          + cos(radians(c.latitude)) * cos(radians(target.latitude))
            * power(sin(radians(c.longitude - target.longitude) / 2), 2)
        ))) <= 150
      else btrim(regexp_replace(lower(c.location), '[^[:alnum:]]+', ' ', 'g'))
         = btrim(regexp_replace(lower(target.location), '[^[:alnum:]]+', ' ', 'g'))
    end
    and (
      nullif(btrim(regexp_replace(lower(c.title), '[^[:alnum:]]+', ' ', 'g')), '')
        = btrim(regexp_replace(lower(target.title), '[^[:alnum:]]+', ' ', 'g'))
      or nullif(btrim(regexp_replace(lower(c.description), '[^[:alnum:]]+', ' ', 'g')), '')
        = btrim(regexp_replace(lower(target.description), '[^[:alnum:]]+', ' ', 'g'))
    )
  );
$$;

create or replace function public.resolve_complaint_group(target_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  target public.complaints%rowtype;
  updated_count integer;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  select c.* into target from public.complaints c where c.id = target_id;
  if not found then
    raise exception 'Complaint not found';
  end if;

  update public.complaints c
  set status = 'Resolved'
  where c.status <> 'Resolved' and public.complaints_match(c, target);

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

revoke all on function public.resolve_complaint_group(uuid) from public, anon;
grant execute on function public.resolve_complaint_group(uuid) to authenticated;

drop policy if exists "Visitors can submit contact for a complaint" on public.complaint_contacts;
create policy "Visitors can submit contact for a complaint"
  on public.complaint_contacts for insert to anon, authenticated with check (true);
drop policy if exists "Only admins can read contact details" on public.complaint_contacts;
create policy "Only admins can read contact details"
  on public.complaint_contacts for select to authenticated using ((select public.is_admin()));

-- No direct table access is granted for admin_users. The is_admin() function checks it securely.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('complaint-photos', 'complaint-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Anyone can upload complaint photos" on storage.objects;
create policy "Anyone can upload complaint photos"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'complaint-photos' and name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$');
drop policy if exists "Only admins can read complaint photos" on storage.objects;
create policy "Only admins can read complaint photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'complaint-photos' and (select public.is_admin()));
drop policy if exists "Only admins can delete complaint photos" on storage.objects;
create policy "Only admins can delete complaint photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'complaint-photos' and (select public.is_admin()));

-- Public bucket for admin completion photos so community members can see resolved issues.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('resolved-photos', 'resolved-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Anyone can view resolved photos" on storage.objects;
create policy "Anyone can view resolved photos"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'resolved-photos');
drop policy if exists "Only admins can upload resolved photos" on storage.objects;
create policy "Only admins can upload resolved photos"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'resolved-photos' and (select public.is_admin()) and name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$');
drop policy if exists "Only admins can delete resolved photos" on storage.objects;
create policy "Only admins can delete resolved photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'resolved-photos' and (select public.is_admin()));
