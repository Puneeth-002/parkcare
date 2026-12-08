// Optional Supabase integration. Without project settings, the site remains in local demo mode.
(async function startSharedComplaints() {
  const url = window.PARKSIDE_SUPABASE_URL;
  const key = window.PARKSIDE_SUPABASE_ANON_KEY;
  const notice = document.querySelector('.login-notice');
  const loginMessage = document.querySelector('#login-message');
  const passwordResetMessage = document.querySelector('#password-reset-message');
  const adminDialog = document.querySelector('#admin-dialog');
  const adminForm = document.querySelector('#admin-form');
  const passwordResetForm = document.querySelector('#set-new-password-form');
  const panel = document.querySelector('#admin-panel');
  const photoPreview = document.querySelector('#photo-preview');
  const photoThumbnail = document.querySelector('#photo-thumbnail');
  const photoName = document.querySelector('#photo-name');
  const photoLocationName = document.querySelector('#photo-location-name');
  const photoGeoMeta = document.querySelector('#photo-geo-meta');
  const cameraLauncher = document.querySelector('#camera-launcher');
  const openCameraBtn = document.querySelector('#open-camera');
  const cameraStage = document.querySelector('#camera-stage');
  const cameraVideo = document.querySelector('#camera-video');
  const cameraGpsDot = document.querySelector('#camera-gps-dot');
  const cameraGpsText = document.querySelector('#camera-gps-text');
  const cameraTimeText = document.querySelector('#camera-time-text');
  const capturePhotoBtn = document.querySelector('#capture-photo');
  const switchCameraBtn = document.querySelector('#switch-camera');
  const closeCameraBtn = document.querySelector('#close-camera');
  const cameraStatus = document.querySelector('#camera-status');
  const cameraStatusText = document.querySelector('#camera-status-text');
  const retryGpsBtn = document.querySelector('#retry-gps');
  const useGpsLocationBtn = document.querySelector('#use-gps-location');
  const retakePhotoBtn = document.querySelector('#retake-photo');
  const removePhotoBtn = document.querySelector('#remove-photo');

  let previewUrl = null;
  let capturedPhoto = null; // { file, geo: { latitude, longitude, accuracy, altitude, locationName, capturedAt } }
  let geoLookupCache = { key: null, promise: null, name: null };

  function formatCoords(lat, lng) {
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lng >= 0 ? 'E' : 'W';
    return `${Math.abs(lat).toFixed(6)}° ${ns}, ${Math.abs(lng).toFixed(6)}° ${ew}`;
  }

  function formatExifDate(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}:${pad(date.getMonth() + 1)}:${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatUtcDateStamp(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getUTCFullYear()}:${pad(date.getUTCMonth() + 1)}:${pad(date.getUTCDate())}`;
  }

  function decimalToDmsRationals(deg) {
    const abs = Math.abs(deg);
    let d = Math.floor(abs);
    const minFloat = (abs - d) * 60;
    let m = Math.floor(minFloat);
    let secNum = Math.round((minFloat - m) * 60 * 10000);
    if (secNum >= 600000) {
      secNum -= 600000;
      m += 1;
    }
    if (m >= 60) {
      m -= 60;
      d += 1;
    }
    return [[d, 1], [m, 1], [secNum, 10000]];
  }

  // Embeds standard EXIF GPS + timestamp metadata into a JPEG byte array.
  function injectExifGpsIntoJpeg(jpegBytes, geo, capturedDate) {
    if (jpegBytes.length < 4 || jpegBytes[0] !== 0xFF || jpegBytes[1] !== 0xD8) {
      return jpegBytes;
    }
    const encoder = new TextEncoder();
    const asciiBytes = str => encoder.encode(`${str}\0`);
    const makeBytes = asciiBytes('Park Care');
    const modelBytes = asciiBytes('Live Geo-Tag Camera');
    const dateStrBytes = asciiBytes(formatExifDate(capturedDate)); // 20 bytes
    const gpsDateBytes = asciiBytes(formatUtcDateStamp(capturedDate)); // 11 bytes

    const latRationals = decimalToDmsRationals(geo.latitude);
    const lngRationals = decimalToDmsRationals(geo.longitude);
    const utcTimeRationals = [
      [capturedDate.getUTCHours(), 1],
      [capturedDate.getUTCMinutes(), 1],
      [capturedDate.getUTCSeconds(), 1]
    ];
    const hasAlt = typeof geo.altitude === 'number' && Number.isFinite(geo.altitude);

    const ifd0Count = 5;
    const exifIfdCount = 2;
    const gpsIfdCount = hasAlt ? 9 : 7;

    const ifd0Offset = 8;
    const ifd0Size = 2 + ifd0Count * 12 + 4;
    const exifIfdOffset = ifd0Offset + ifd0Size;
    const exifIfdSize = 2 + exifIfdCount * 12 + 4;
    const gpsIfdOffset = exifIfdOffset + exifIfdSize;
    const gpsIfdSize = 2 + gpsIfdCount * 12 + 4;

    let dataCursor = gpsIfdOffset + gpsIfdSize;
    const dataChunks = [];
    function allocData(bytes) {
      const offset = dataCursor;
      dataChunks.push(bytes);
      dataCursor += bytes.length;
      if (bytes.length % 2 === 1) {
        dataChunks.push(new Uint8Array([0]));
        dataCursor += 1;
      }
      return offset;
    }
    function rationalsToBytes(pairs) {
      const buf = new ArrayBuffer(pairs.length * 8);
      const view = new DataView(buf);
      pairs.forEach(([num, den], idx) => {
        view.setUint32(idx * 8, num >>> 0, false);
        view.setUint32(idx * 8 + 4, den >>> 0, false);
      });
      return new Uint8Array(buf);
    }

    const makeOff = allocData(makeBytes);
    const modelOff = allocData(modelBytes);
    const dateTimeOff = allocData(dateStrBytes);
    const dateOrigOff = allocData(dateStrBytes);
    const dateDigOff = allocData(dateStrBytes);
    const latOff = allocData(rationalsToBytes(latRationals));
    const lngOff = allocData(rationalsToBytes(lngRationals));
    const altOff = hasAlt ? allocData(rationalsToBytes([[Math.round(Math.abs(geo.altitude) * 100), 100]])) : 0;
    const gpsTimeOff = allocData(rationalsToBytes(utcTimeRationals));
    const gpsDateOff = allocData(gpsDateBytes);

    const tiffLength = dataCursor;
    const tiffBuf = new ArrayBuffer(tiffLength);
    const view = new DataView(tiffBuf);
    const out = new Uint8Array(tiffBuf);

    // TIFF header: big-endian ("MM"), 0x002A, offset to IFD0 (8)
    view.setUint16(0, 0x4D4D, false);
    view.setUint16(2, 0x002A, false);
    view.setUint32(4, ifd0Offset, false);

    function writeEntry(pos, tag, type, count, valueOrOffset, isInlineBytes = false) {
      view.setUint16(pos, tag, false);
      view.setUint16(pos + 2, type, false);
      view.setUint32(pos + 4, count, false);
      if (isInlineBytes) {
        for (let i = 0; i < 4; i += 1) {
          out[pos + 8 + i] = valueOrOffset[i] || 0;
        }
      } else {
        view.setUint32(pos + 8, valueOrOffset >>> 0, false);
      }
    }

    // IFD0 (sorted ascending by tag)
    let p = ifd0Offset;
    view.setUint16(p, ifd0Count, false); p += 2;
    writeEntry(p, 0x010F, 2, makeBytes.length, makeOff); p += 12;
    writeEntry(p, 0x0110, 2, modelBytes.length, modelOff); p += 12;
    writeEntry(p, 0x0132, 2, dateStrBytes.length, dateTimeOff); p += 12;
    writeEntry(p, 0x8769, 4, 1, exifIfdOffset); p += 12;
    writeEntry(p, 0x8825, 4, 1, gpsIfdOffset); p += 12;
    view.setUint32(p, 0, false);

    // ExifIFD
    p = exifIfdOffset;
    view.setUint16(p, exifIfdCount, false); p += 2;
    writeEntry(p, 0x9003, 2, dateStrBytes.length, dateOrigOff); p += 12;
    writeEntry(p, 0x9004, 2, dateStrBytes.length, dateDigOff); p += 12;
    view.setUint32(p, 0, false);

    // GPSIFD (sorted ascending by tag)
    p = gpsIfdOffset;
    view.setUint16(p, gpsIfdCount, false); p += 2;
    writeEntry(p, 0x0000, 1, 4, [2, 3, 0, 0], true); p += 12;
    writeEntry(p, 0x0001, 2, 2, [geo.latitude >= 0 ? 78 : 83, 0, 0, 0], true); p += 12;
    writeEntry(p, 0x0002, 5, 3, latOff); p += 12;
    writeEntry(p, 0x0003, 2, 2, [geo.longitude >= 0 ? 69 : 87, 0, 0, 0], true); p += 12;
    writeEntry(p, 0x0004, 5, 3, lngOff); p += 12;
    if (hasAlt) {
      writeEntry(p, 0x0005, 1, 1, [geo.altitude >= 0 ? 0 : 1, 0, 0, 0], true); p += 12;
      writeEntry(p, 0x0006, 5, 1, altOff); p += 12;
    }
    writeEntry(p, 0x0007, 5, 3, gpsTimeOff); p += 12;
    writeEntry(p, 0x001D, 2, gpsDateBytes.length, gpsDateOff); p += 12;
    view.setUint32(p, 0, false);

    let writeAt = gpsIfdOffset + gpsIfdSize;
    for (const chunk of dataChunks) {
      out.set(chunk, writeAt);
      writeAt += chunk.length;
    }

    // Wrap TIFF inside APP1 ("Exif\0\0") segment
    const app1Len = 2 + 6 + tiffLength;
    const app1 = new Uint8Array(2 + app1Len);
    app1[0] = 0xFF;
    app1[1] = 0xE1;
    app1[2] = (app1Len >> 8) & 0xFF;
    app1[3] = app1Len & 0xFF;
    app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
    app1.set(out, 10);

    // Insert right after APP0 JFIF if present, otherwise right after SOI (FF D8)
    let insertOffset = 2;
    if (jpegBytes[2] === 0xFF && jpegBytes[3] === 0xE0 && jpegBytes.length >= 6) {
      const app0Len = (jpegBytes[4] << 8) | jpegBytes[5];
      if (4 + app0Len <= jpegBytes.length) insertOffset = 4 + app0Len;
    }
    const result = new Uint8Array(jpegBytes.length + app1.length);
    result.set(jpegBytes.subarray(0, insertOffset), 0);
    result.set(app1, insertOffset);
    result.set(jpegBytes.subarray(insertOffset), insertOffset + app1.length);
    return result;
  }

  function joinUniqueParts(parts, maxParts = 4) {
    const seen = new Set();
    const out = [];
    for (const raw of parts) {
      const part = String(raw || '').trim();
      if (!part) continue;
      const lower = part.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(part);
      if (out.length >= maxParts) break;
    }
    return out.join(', ');
  }

  async function fetchJsonWithTimeout(targetUrl, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(targetUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function lookupLocationName(lat, lng) {
    const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
    const nom = await fetchJsonWithTimeout(nomUrl, 3500);
    if (nom && nom.address) {
      const a = nom.address;
      const place = a.leisure || a.park || a.garden || a.amenity || a.building;
      const street = a.road || a.pedestrian || a.footway || a.path;
      const area = a.neighbourhood || a.suburb || a.quarter || a.residential || a.village || a.town;
      const city = a.city || a.state_district || a.county;
      const formatted = joinUniqueParts([place, street, area, city, a.state], 4);
      if (formatted) return formatted;
    }
    if (nom && nom.display_name) {
      const shortName = joinUniqueParts(nom.display_name.split(','), 3);
      if (shortName) return shortName;
    }

    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`;
    const bdc = await fetchJsonWithTimeout(bdcUrl, 3500);
    if (bdc) {
      const formatted = joinUniqueParts([bdc.locality, bdc.city, bdc.principalSubdivision], 3);
      if (formatted) return formatted;
    }
    return null;
  }

  function resolveLocationName(lat, lng) {
    const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    if (geoLookupCache.key === key && geoLookupCache.promise) {
      return geoLookupCache.promise;
    }
    const promise = lookupLocationName(lat, lng).then(name => {
      if (geoLookupCache.key === key) {
        geoLookupCache.name = name;
      }
      return name;
    });
    geoLookupCache = { key, promise, name: null };
    return promise;
  }

  function getSingleGpsFix() {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) {
        reject(new Error('Geolocation unsupported'));
        return;
      }
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 0
      });
    });
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const lines = [];
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
    return lines;
  }

  async function renderGeoTaggedJpegFromVideo(videoEl, geo, capturedDate, headerLeft) {
    const srcW = videoEl.videoWidth;
    const srcH = videoEl.videoHeight;
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(videoEl, 0, 0, width, height);

    const padX = Math.max(12, Math.round(width * 0.025));
    const padY = Math.max(10, Math.round(width * 0.018));
    const maxTextWidth = width - padX * 2;
    const baseFont = Math.max(11, Math.min(20, Math.round(width * 0.028)));
    const metaFont = Math.max(10, Math.round(baseFont * 0.88));
    const headerFont = `700 ${baseFont}px "DM Sans", system-ui, sans-serif`;
    const locationFont = `700 ${metaFont}px "DM Sans", system-ui, sans-serif`;
    const gpsFont = `600 ${metaFont}px "DM Sans", system-ui, sans-serif`;

    const localStamp = capturedDate.toLocaleString();
    const acc = Number.isFinite(geo.accuracy) ? ` (±${Math.round(geo.accuracy)} m)` : '';
    const gpsLineText = `GPS: ${formatCoords(geo.latitude, geo.longitude)}${acc} · UTC ${capturedDate.toISOString().replace('T', ' ').slice(0, 19)}Z`;

    const rows = [];
    ctx.font = headerFont;
    const leftWidth = ctx.measureText(headerLeft).width;
    const rightWidth = ctx.measureText(localStamp).width;
    if (leftWidth + rightWidth + padX <= maxTextWidth) {
      rows.push({ font: headerFont, color: '#ffffff', left: headerLeft, right: localStamp, size: baseFont });
    } else {
      for (const line of wrapCanvasText(ctx, headerLeft, maxTextWidth)) {
        rows.push({ font: headerFont, color: '#ffffff', left: line, size: baseFont });
      }
      rows.push({ font: gpsFont, color: '#dce8de', left: localStamp, size: metaFont });
    }

    if (geo.locationName) {
      ctx.font = locationFont;
      for (const line of wrapCanvasText(ctx, `Location: ${geo.locationName}`, maxTextWidth)) {
        rows.push({ font: locationFont, color: '#e6f6e8', left: line, size: metaFont });
      }
    }

    ctx.font = gpsFont;
    for (const line of wrapCanvasText(ctx, gpsLineText, maxTextWidth)) {
      rows.push({ font: gpsFont, color: '#bdd9c2', left: line, size: metaFont });
    }

    const lineGap = Math.max(4, Math.round(baseFont * 0.35));
    const totalTextHeight = rows.reduce((sum, r) => sum + r.size, 0) + Math.max(0, rows.length - 1) * lineGap;
    const barHeight = padY * 2 + totalTextHeight;

    ctx.fillStyle = 'rgba(15, 29, 21, 0.82)';
    ctx.fillRect(0, height - barHeight, width, barHeight);

    ctx.textBaseline = 'top';
    let cursorY = height - barHeight + padY;
    for (const row of rows) {
      ctx.font = row.font;
      ctx.fillStyle = row.color;
      ctx.textAlign = 'left';
      ctx.fillText(row.left, padX, cursorY);
      if (row.right) {
        ctx.textAlign = 'right';
        ctx.fillText(row.right, width - padX, cursorY);
      }
      cursorY += row.size + lineGap;
    }

    const toJpegBlob = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    let blob = await toJpegBlob(0.88);
    if (!blob) throw new Error('Could not encode captured photo.');
    if (blob.size > 4.8 * 1024 * 1024) {
      blob = await toJpegBlob(0.72);
    }

    let jpegBytes = new Uint8Array(await blob.arrayBuffer());
    try {
      jpegBytes = injectExifGpsIntoJpeg(jpegBytes, geo, capturedDate);
    } catch {
      // Fallback to stamped JPEG without EXIF if EXIF injection fails unexpectedly
    }

    const pad = n => String(n).padStart(2, '0');
    const stamp = `${capturedDate.getFullYear()}${pad(capturedDate.getMonth() + 1)}${pad(capturedDate.getDate())}-${pad(capturedDate.getHours())}${pad(capturedDate.getMinutes())}${pad(capturedDate.getSeconds())}`;
    return new File([jpegBytes], `parkcare-geotag-${stamp}.jpg`, {
      type: 'image/jpeg',
      lastModified: capturedDate.getTime()
    });
  }

  function createLiveGeoCameraController(el, { getHeaderLabel, onBeforeOpen, onAfterStop, onCaptured }) {
    let activeStream = null;
    let geoWatchId = null;
    let clockTimer = null;
    let latestGeo = null;
    let currentFacingMode = 'environment';
    let sessionToken = 0;

    function showStatus(message, { isInfo = false, allowGpsRetry = false } = {}) {
      el.statusText.textContent = message;
      el.statusBox.classList.toggle('info', isInfo);
      el.retryGpsBtn.hidden = !allowGpsRetry;
      el.statusBox.classList.add('visible');
    }

    function hideStatus() {
      el.statusBox.classList.remove('visible', 'info');
      el.statusText.textContent = '';
      el.retryGpsBtn.hidden = true;
    }

    function stop() {
      sessionToken += 1;
      if (activeStream) {
        activeStream.getTracks().forEach(track => track.stop());
        activeStream = null;
      }
      el.video.srcObject = null;
      if (geoWatchId !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(geoWatchId);
        geoWatchId = null;
      }
      if (clockTimer !== null) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
      el.stage.classList.remove('visible');
      el.captureBtn.disabled = true;
      if (el.launcher) el.launcher.hidden = false;
      if (onAfterStop) onAfterStop();
    }

    function updateGpsHud(position) {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
      const cachedName = geoLookupCache.key === key ? geoLookupCache.name : null;

      latestGeo = {
        latitude: lat,
        longitude: lng,
        accuracy: position.coords.accuracy,
        altitude: position.coords.altitude,
        locationName: cachedName
      };
      el.gpsDot.className = 'gps-dot locked';
      const acc = Number.isFinite(latestGeo.accuracy) ? ` (±${Math.round(latestGeo.accuracy)} m)` : '';
      const coordsText = `${formatCoords(latestGeo.latitude, latestGeo.longitude)}${acc}`;
      el.gpsText.textContent = cachedName ? `${cachedName} · ${coordsText}` : coordsText;
      hideStatus();

      resolveLocationName(lat, lng).then(name => {
        if (!name || !latestGeo) return;
        const currentKey = `${latestGeo.latitude.toFixed(3)},${latestGeo.longitude.toFixed(3)}`;
        if (currentKey !== key) return;
        latestGeo.locationName = name;
        if (activeStream) {
          const currentAcc = Number.isFinite(latestGeo.accuracy) ? ` (±${Math.round(latestGeo.accuracy)} m)` : '';
          el.gpsText.textContent = `${name} · ${formatCoords(latestGeo.latitude, latestGeo.longitude)}${currentAcc}`;
        }
      });
    }

    function handleGpsError(error) {
      el.gpsDot.className = 'gps-dot error';
      if (error && error.code === 1) {
        el.gpsText.textContent = 'Location access denied';
        showStatus('Location permission is needed to geo-tag your live photo. Allow location access in your browser, then tap Retry GPS.', { allowGpsRetry: true });
      } else if (error && error.code === 3) {
        el.gpsText.textContent = 'GPS timed out';
        showStatus('Could not get a GPS fix in time. Move to an open area or tap Retry GPS.', { allowGpsRetry: true });
      } else {
        el.gpsText.textContent = 'GPS unavailable';
        showStatus('Your device location is currently unavailable. Enable location services and tap Retry GPS.', { allowGpsRetry: true });
      }
    }

    function startGpsWatch() {
      if (!('geolocation' in navigator)) {
        el.gpsDot.className = 'gps-dot error';
        el.gpsText.textContent = 'GPS unsupported';
        showStatus('This browser does not support geolocation, so live geo-tagged photos cannot be captured here.');
        return;
      }
      if (geoWatchId !== null) {
        navigator.geolocation.clearWatch(geoWatchId);
      }
      latestGeo = null;
      el.gpsDot.className = 'gps-dot';
      el.gpsText.textContent = 'Acquiring live GPS…';
      geoWatchId = navigator.geolocation.watchPosition(updateGpsHud, handleGpsError, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      });
    }

    async function start() {
      hideStatus();
      if (!window.isSecureContext) {
        showStatus('Live camera and GPS require HTTPS (or localhost).');
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showStatus('This browser does not support live camera access.');
        return;
      }
      stop();
      if (onBeforeOpen) onBeforeOpen();
      const myToken = sessionToken;
      if (el.launcher) el.launcher.hidden = true;
      el.stage.classList.add('visible');
      el.captureBtn.disabled = true;

      const updateClock = () => {
        el.timeText.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      };
      updateClock();
      clockTimer = setInterval(updateClock, 1000);
      startGpsWatch();

      try {
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: currentFacingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        if (myToken !== sessionToken) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        activeStream = stream;
        el.video.srcObject = stream;
        await el.video.play();
        if (el.video.readyState < 1 || !el.video.videoWidth) {
          await new Promise(resolve => {
            el.video.addEventListener('loadedmetadata', resolve, { once: true });
            setTimeout(resolve, 1500);
          });
        }
        if (myToken !== sessionToken) return;
        el.captureBtn.disabled = false;

        if (navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          if (myToken !== sessionToken) return;
          const videoInputs = devices.filter(d => d.kind === 'videoinput');
          el.switchBtn.hidden = videoInputs.length < 2;
        }
      } catch (error) {
        if (myToken !== sessionToken) return;
        stop();
        const denied = error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError');
        showStatus(denied
          ? 'Camera permission was denied. Allow camera access in your browser settings and try again.'
          : 'Could not start the camera. Make sure a camera is connected and not in use by another app.');
      }
    }

    el.closeBtn.addEventListener('click', () => {
      stop();
      hideStatus();
    });
    el.switchBtn.addEventListener('click', () => {
      currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
      start();
    });
    el.retryGpsBtn.addEventListener('click', startGpsWatch);

    el.captureBtn.addEventListener('click', async () => {
      if (!activeStream || el.video.readyState < 2 || !el.video.videoWidth) return;
      el.captureBtn.disabled = true;
      const prevLabel = el.captureBtn.textContent;

      if (!latestGeo) {
        el.captureBtn.textContent = 'Getting live GPS…';
        try {
          const position = await getSingleGpsFix();
          updateGpsHud(position);
        } catch (err) {
          handleGpsError(err);
          el.captureBtn.textContent = prevLabel;
          el.captureBtn.disabled = false;
          return;
        }
      }

      el.captureBtn.textContent = 'Resolving location…';
      try {
        let resolvedName = latestGeo.locationName;
        if (!resolvedName) {
          resolvedName = await resolveLocationName(latestGeo.latitude, latestGeo.longitude);
          if (resolvedName) latestGeo.locationName = resolvedName;
        }

        el.captureBtn.textContent = 'Tagging photo…';
        const capturedDate = new Date();
        const geoSnapshot = { ...latestGeo, locationName: resolvedName || null, capturedAt: capturedDate.toISOString() };
        const headerLabel = getHeaderLabel ? getHeaderLabel() : 'Park Care · Live Geo-Tagged Photo';
        const file = await renderGeoTaggedJpegFromVideo(el.video, geoSnapshot, capturedDate, headerLabel);
        if (file.size > 5 * 1024 * 1024) {
          showStatus('Captured image exceeded 5 MB. Please try capturing again.');
          el.captureBtn.textContent = prevLabel;
          el.captureBtn.disabled = false;
          return;
        }

        await onCaptured({ file, geo: geoSnapshot, capturedDate, setButtonText: t => { el.captureBtn.textContent = t; } });
      } catch (err) {
        showStatus(err && err.message ? err.message : 'Could not capture the photo. Please try again.');
      } finally {
        el.captureBtn.textContent = prevLabel;
        if (activeStream) el.captureBtn.disabled = false;
      }
    });

    return { start, stop, showStatus, hideStatus };
  }

  const citizenCamera = createLiveGeoCameraController(
    {
      launcher: cameraLauncher,
      stage: cameraStage,
      video: cameraVideo,
      gpsDot: cameraGpsDot,
      gpsText: cameraGpsText,
      timeText: cameraTimeText,
      captureBtn: capturePhotoBtn,
      switchBtn: switchCameraBtn,
      closeBtn: closeCameraBtn,
      statusBox: cameraStatus,
      statusText: cameraStatusText,
      retryGpsBtn
    },
    {
      getHeaderLabel: () => {
        const parkInput = document.querySelector('#park')?.value.trim();
        return parkInput ? `Park Care · ${parkInput.slice(0, 32)}` : 'Park Care · Live Geo-Tagged Photo';
      },
      onCaptured: ({ file, geo, capturedDate }) => {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(file);
        capturedPhoto = { file, geo };

        photoThumbnail.src = previewUrl;
        photoName.textContent = `Live geo-tagged photo (${Math.round(file.size / 1024)} KB)`;
        photoLocationName.textContent = geo.locationName || 'Location name unavailable (GPS coordinates saved)';
        const acc = Number.isFinite(geo.accuracy) ? ` · ±${Math.round(geo.accuracy)} m` : '';
        photoGeoMeta.textContent = `${formatCoords(geo.latitude, geo.longitude)}${acc} · ${capturedDate.toLocaleString()}`;
        photoPreview.classList.add('visible');

        const locationInput = document.querySelector('#location');
        if (locationInput && !locationInput.value.trim() && geo.locationName) {
          locationInput.value = geo.locationName;
        }

        citizenCamera.stop();
        citizenCamera.hideStatus();
        updateFormPriorityAlert();
      }
    }
  );

  function updateFormPriorityAlert() {
    const alertEl = document.querySelector('#form-priority-alert');
    if (!alertEl || !window.parkCarePriority) return;
    const draft = {
      title: document.querySelector('#title')?.value.trim() || '',
      park: document.querySelector('#park')?.value.trim() || '',
      category: document.querySelector('#category')?.value || '',
      location: document.querySelector('#location')?.value.trim() || '',
      description: document.querySelector('#description')?.value.trim() || '',
      latitude: capturedPhoto?.geo?.latitude,
      longitude: capturedPhoto?.geo?.longitude
    };
    if (!draft.park && !draft.title && !Number.isFinite(draft.latitude)) {
      alertEl.hidden = true;
      alertEl.textContent = '';
      return;
    }
    const { matches, sameParkCount, reasons } = window.parkCarePriority.findMatches(draft, reports);
    if (!matches.length && sameParkCount < 2) {
      alertEl.hidden = true;
      alertEl.textContent = '';
      return;
    }
    const count = Math.max(matches.length, sameParkCount);
    const reasonText = reasons.length ? reasons.join(', ') : 'same park';
    const parkLabel = draft.park || 'this location';
    alertEl.innerHTML = `<strong>Priority alert (${esc(reasonText)})</strong> ${count} unresolved ${count === 1 ? 'report matches' : 'reports match'} ${esc(parkLabel)}. Submitting will mark this as a priority issue to resolve first.`;
    alertEl.hidden = false;
  }

  ['#title', '#park', '#category', '#location', '#description'].forEach(sel => {
    const fieldEl = document.querySelector(sel);
    if (fieldEl) fieldEl.addEventListener('input', updateFormPriorityAlert);
  });

  function clearCapturedPhoto() {
    citizenCamera.stop();
    citizenCamera.hideStatus();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    capturedPhoto = null;
    photoPreview.classList.remove('visible');
    photoThumbnail.removeAttribute('src');
    photoLocationName.textContent = '';
    photoGeoMeta.textContent = '';
    updateFormPriorityAlert();
  }

  openCameraBtn.addEventListener('click', citizenCamera.start);

  useGpsLocationBtn.addEventListener('click', () => {
    if (!capturedPhoto) return;
    const locationInput = document.querySelector('#location');
    const coords = `${capturedPhoto.geo.latitude.toFixed(6)}, ${capturedPhoto.geo.longitude.toFixed(6)}`;
    const name = capturedPhoto.geo.locationName;
    const label = name ? `${name} (${coords})` : coords;
    const existing = locationInput.value.trim();
    if (!existing || existing === name) {
      locationInput.value = label;
    } else if (!existing.includes(coords)) {
      locationInput.value = `${existing} (${coords})`;
    }
    locationInput.focus();
  });

  retakePhotoBtn.addEventListener('click', () => {
    citizenCamera.start();
  });

  removePhotoBtn.addEventListener('click', clearCapturedPhoto);

  window.addEventListener('pagehide', () => {
    citizenCamera.stop();
  });
  window.parkCareLiveCamera = {
    getCaptured: () => capturedPhoto,
    clear: clearCapturedPhoto
  };

  if (!url || !key) {
    notice.textContent = 'Shared admin access is not connected yet. Create a Supabase project, run supabase-setup.sql, and add its project URL and publishable key to supabase-config.js.';
    document.querySelector('#photo-help').textContent = 'Live camera geo-tagging runs locally in demo mode; connect Supabase to upload photo files to shared storage.';
    return;
  }

  let client;
  try {
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
    client = createClient(url, key);
  } catch (error) {
    notice.textContent = 'The shared complaint service could not load. Check the internet connection and Supabase settings.';
    return;
  }
  notice.textContent = 'Sign in with the administrator account assigned to this site. Use the password reset link if you need to choose a password.';

  let adminSession = null;
  const adminLogin = document.querySelector('#open-admin');
  const headerSignOut = document.querySelector('#header-admin-logout');
  const signOutButtons = [headerSignOut, document.querySelector('#admin-logout')];
  const issuePanel = document.querySelector('#issue');
  const reportsSection = document.querySelector('#reports');
  const reportLink = document.querySelector('a[href="#issue"]');

  function showToast(message) {
    const toast = document.querySelector('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 4500);
  }

  function setAdminSession(session) {
    adminSession = session;
    const signedIn = Boolean(session);
    if (signedIn) citizenCamera.stop();
    else if (adminCameraDialog && adminCameraDialog.open) adminCameraDialog.close();
    adminLogin.hidden = signedIn;
    headerSignOut.hidden = !signedIn;
    issuePanel.hidden = signedIn;
    if (reportsSection) reportsSection.hidden = signedIn;
    reportLink.hidden = signedIn;
    issuePanel.parentElement.classList.toggle('admin-board', signedIn);
  }
  let supportsGeoColumns = true;
  let supportsResolvedPhotoColumn = true;
  let supportsResolvedGeoColumns = true;
  reports = [];
  render();
  updateStats();

  function isMissingColumnError(error, names) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return error.code === '42703' || error.code === 'PGRST204' || names.some(name => msg.includes(name));
  }

  function isMissingGeoColumnError(error) {
    return isMissingColumnError(error, ['latitude', 'longitude', 'geo_accuracy', 'photo_captured_at']);
  }

  function isMissingResolvedPhotoError(error) {
    return isMissingColumnError(error, ['resolved_photo_path']);
  }

  function isMissingResolvedGeoError(error) {
    return isMissingColumnError(error, ['resolved_latitude', 'resolved_longitude', 'resolved_geo_accuracy', 'resolved_location_name', 'resolved_photo_captured_at']);
  }

  function updateStats() {
    document.querySelector('#stat-total').textContent = reports.length;
    document.querySelector('#stat-resolved').textContent = reports.filter(r => r.status === 'Resolved').length;
    document.querySelector('#stat-parks').textContent = new Set(reports.map(r => r.park.toLowerCase())).size;
  }

  function friendlyDate(value) {
    if (!value) return 'Recently';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Recently' : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
  }

  async function loadReports() {
    async function fetchAll(withGeo, withResolvedPhoto, withResolvedGeo) {
      const rows = [];
      let error = null;
      const cols = ['id', 'title', 'park', 'location', 'category', 'description', 'status', 'created_at'];
      if (withGeo) cols.push('latitude', 'longitude', 'geo_accuracy', 'photo_captured_at');
      if (withResolvedPhoto) cols.push('resolved_photo_path');
      if (withResolvedGeo) cols.push('resolved_latitude', 'resolved_longitude', 'resolved_geo_accuracy', 'resolved_location_name', 'resolved_photo_captured_at');
      if (adminSession) {
        cols.push('photo_path', 'complaint_contacts(email)');
      }
      const selectCols = cols.join(',');
      for (let offset = 0; ; offset += 1000) {
        const query = client.from('complaints').select(selectCols).order('created_at', { ascending: false });
        const page = await query.range(offset, offset + 999);
        if (page.error) { error = page.error; break; }
        rows.push(...(page.data || []));
        if (!page.data || page.data.length < 1000) break;
      }
      return { rows, error };
    }

    let { rows, error } = await fetchAll(supportsGeoColumns, supportsResolvedPhotoColumn, supportsResolvedGeoColumns);
    if (error && supportsResolvedGeoColumns && isMissingResolvedGeoError(error)) {
      supportsResolvedGeoColumns = false;
      ({ rows, error } = await fetchAll(supportsGeoColumns, supportsResolvedPhotoColumn, false));
    }
    if (error && supportsResolvedPhotoColumn && isMissingResolvedPhotoError(error)) {
      supportsResolvedPhotoColumn = false;
      ({ rows, error } = await fetchAll(supportsGeoColumns, false, supportsResolvedGeoColumns));
    }
    if (error && supportsGeoColumns && isMissingGeoColumnError(error)) {
      supportsGeoColumns = false;
      ({ rows, error } = await fetchAll(false, supportsResolvedPhotoColumn, supportsResolvedGeoColumns));
    }
    if (error) {
      document.querySelector('#report-list').innerHTML = '<div class="empty">Could not load shared reports. Check the Supabase setup.</div>';
      document.querySelector('#admin-list').innerHTML = adminSession ? `<div class="admin-error">${esc(error.message)}</div>` : '';
      return;
    }
    reports = rows.map(row => {
      let resolvedPhotoUrl = null;
      if (row.resolved_photo_path) {
        const { data } = client.storage.from('resolved-photos').getPublicUrl(row.resolved_photo_path);
        resolvedPhotoUrl = data?.publicUrl || null;
      }
      return { ...row, date: friendlyDate(row.created_at), resolved_photo_url: resolvedPhotoUrl };
    });
    render();
    updateStats();
    await renderAdmin();
  }

  async function renderAdmin() {
    if (!adminSession) return;
    panel.classList.add('visible');
    document.querySelector('#admin-email-label').textContent = adminSession.user.email || '';
    document.querySelector('#admin-count').textContent = `${reports.length} ${reports.length === 1 ? 'complaint' : 'complaints'}`;

    const { byItem, alerts } = window.parkCarePriority ? window.parkCarePriority.analyze(reports) : { byItem: new Map(), alerts: [] };
    const adminAlertBox = document.querySelector('#admin-priority-alert');
    if (adminAlertBox) {
      if (alerts.length) {
        adminAlertBox.innerHTML = `<strong>Priority alert — solve these issues first (${alerts.length})</strong><ul>${alerts.map(a => `<li>${esc(a.summary)}</li>`).join('')}</ul>`;
        adminAlertBox.hidden = false;
      } else {
        adminAlertBox.hidden = true;
        adminAlertBox.innerHTML = '';
      }
    }

    const orderedReports = [...reports].sort((a, b) => {
      const ra = a.status === 'Resolved' ? 2 : byItem.get(a)?.isPriority ? 0 : 1;
      const rb = b.status === 'Resolved' ? 2 : byItem.get(b)?.isPriority ? 0 : 1;
      if (ra !== rb) return ra - rb;
      if (ra === 0) {
        const sa = byItem.get(a)?.score || 0;
        const sb = byItem.get(b)?.score || 0;
        if (sa !== sb) return sb - sa;
      }
      return 0;
    });

    document.querySelector('#admin-list').innerHTML = orderedReports.length ? (await Promise.all(orderedReports.map(async r => {
      const contact = Array.isArray(r.complaint_contacts) ? r.complaint_contacts[0] : r.complaint_contacts;
      const pInfo = byItem.get(r);
      const priorityBadge = pInfo && r.status !== 'Resolved'
        ? `<span class="priority-badge">Priority · Solve first (${pInfo.count} reports · ${esc(pInfo.reasons.join(', '))})</span>`
        : '';
      const photoLinks = [];
      if (r.photo_path) {
        const { data } = await client.storage.from('complaint-photos').createSignedUrl(r.photo_path, 3600);
        if (data?.signedUrl) photoLinks.push(`<a href="${esc(data.signedUrl)}" target="_blank" rel="noopener">View live geo-tagged photo</a>`);
      }
      if (r.resolved_photo_url) {
        photoLinks.push(`<a href="${esc(r.resolved_photo_url)}" target="_blank" rel="noopener">View completion photo</a>`);
      }
      const photoHtml = photoLinks.length ? `<div class="admin-photo-links">${photoLinks.join('')}</div>` : '';
      const hasGeo = typeof r.latitude === 'number' && typeof r.longitude === 'number' && Number.isFinite(r.latitude) && Number.isFinite(r.longitude);
      const geoInfo = hasGeo
        ? `<p><a class="admin-geo-link" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(r.latitude.toFixed(6))}&mlon=${encodeURIComponent(r.longitude.toFixed(6))}#map=17/${encodeURIComponent(r.latitude.toFixed(6))}/${encodeURIComponent(r.longitude.toFixed(6))}" target="_blank" rel="noopener">GPS: ${esc(formatCoords(r.latitude, r.longitude))}</a>${Number.isFinite(r.geo_accuracy) ? ` (±${Math.round(r.geo_accuracy)} m)` : ''}</p>`
        : '';
      const canDelete = Boolean(r.resolved_photo_path);
      const similarMatches = (r.status === 'Resolved' && window.parkCarePriority)
        ? window.parkCarePriority.findSimilarForDeletion(r, reports)
        : [];
      const deleteHint = !canDelete
        ? '<span class="admin-delete-hint">Upload geo-tagged completion photo to unlock delete</span>'
        : similarMatches.length
          ? `<span class="admin-delete-hint">+${similarMatches.length} similar ${similarMatches.length === 1 ? 'issue' : 'issues'} (same problem &amp; location) will also be deleted</span>`
          : '';
      const resolvedTools = r.status === 'Resolved'
        ? `<div class="admin-resolved-tools"><button type="button" class="admin-upload-btn" data-capture-resolved-for="${esc(r.id)}">${canDelete ? 'Retake geo-tagged completion photo' : 'Capture geo-tagged completion photo'}</button><button type="button" class="admin-delete-btn" data-delete-report-id="${esc(r.id)}"${canDelete ? '' : ' disabled title="Upload a geo-tagged completion photo first to enable deleting"'}>${canDelete && similarMatches.length ? `Delete issue (+${similarMatches.length} similar)` : 'Delete issue'}</button>${deleteHint}</div>`
        : '';
      return `<article class="admin-report"><div><strong>${esc(r.title)}${priorityBadge}</strong><p>${esc(r.park)}${r.location ? ' · ' + esc(r.location) : ''} · ${esc(r.category)} · ${esc(r.date)}</p><p>${esc(r.description)}</p>${geoInfo}<small>Reporter email: ${contact?.email ? esc(contact.email) : 'Not provided'}</small>${photoHtml}${resolvedTools}</div><div class="admin-controls"><label><span class="sr-only">Update status for ${esc(r.title)}</span><select data-report-id="${esc(r.id)}" aria-label="Update status for ${esc(r.title)}"><option ${r.status === 'Open' ? 'selected' : ''}>Open</option><option ${r.status === 'In progress' ? 'selected' : ''}>In progress</option><option ${r.status === 'Resolved' ? 'selected' : ''}>Resolved</option></select></label></div></article>`;
    }))).join('') : '<div class="empty">No complaints have been submitted yet.</div>';
  }

  async function verifyAdmin(session) {
    if (!session) return false;
    const { data, error } = await client.rpc('is_admin');
    return !error && data === true;
  }

  document.querySelector('#request-password-reset').addEventListener('click', async event => {
    const email = document.querySelector('#admin-email').value.trim();
    loginMessage.classList.remove('show');
    if (!email) {
      loginMessage.textContent = 'Enter your email address first, then request a reset link.';
      loginMessage.classList.add('show');
      document.querySelector('#admin-email').focus();
      return;
    }
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Sending…';
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}${window.location.pathname}`
    });
    loginMessage.textContent = error
      ? error.status === 429
        ? 'Supabase’s built-in email service allows 2 authentication emails per hour. Wait about an hour after the last invite or sign-in email, then try again.'
        : 'Could not send a reset link. Check the email address and try again.'
      : 'If this email belongs to an account, a password reset link will arrive shortly.';
    loginMessage.classList.add('show');
    button.disabled = false;
    button.textContent = 'Forgot password? Send a reset link';
  });

  client.auth.onAuthStateChange(event => {
    if (event !== 'PASSWORD_RECOVERY') return;
    loginMessage.classList.remove('show');
    adminForm.hidden = true;
    passwordResetForm.hidden = false;
    if (!adminDialog.open) adminDialog.showModal();
    document.querySelector('#new-admin-password').focus();
  });

  passwordResetForm.addEventListener('submit', async event => {
    event.preventDefault();
    passwordResetMessage.classList.remove('show');
    const password = document.querySelector('#new-admin-password').value;
    const confirmation = document.querySelector('#confirm-admin-password').value;
    if (password !== confirmation) {
      passwordResetMessage.textContent = 'Those passwords do not match.';
      passwordResetMessage.classList.add('show');
      return;
    }
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Saving…';
    const { error } = await client.auth.updateUser({ password });
    if (error) {
      passwordResetMessage.textContent = 'Could not update the password. The reset link may have expired; request another one.';
      passwordResetMessage.classList.add('show');
    } else {
      const { data } = await client.auth.getSession();
      if (await verifyAdmin(data.session)) {
        setAdminSession(data.session);
        passwordResetForm.reset();
        passwordResetForm.hidden = true;
        adminForm.hidden = false;
        adminDialog.close();
        await loadReports();
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        passwordResetMessage.textContent = 'Password updated, but this account is not on the administrator list.';
        passwordResetMessage.classList.add('show');
      }
    }
    button.disabled = false;
    button.textContent = 'Save new password';
  });

  adminForm.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    loginMessage.classList.remove('show');
    const button = adminForm.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Signing in…';
    const form = new FormData(adminForm);
    const { data, error } = await client.auth.signInWithPassword({ email: form.get('admin-email'), password: form.get('admin-password') });
    if (error) {
      loginMessage.textContent = 'Sign-in failed. Check the email and password, then try again.';
      loginMessage.classList.add('show');
    } else if (!(await verifyAdmin(data.session))) {
      await client.auth.signOut();
      loginMessage.textContent = 'This account is not on the administrator list.';
      loginMessage.classList.add('show');
    } else {
      setAdminSession(data.session);
      adminForm.reset();
      adminDialog.close();
      await loadReports();
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    button.disabled = false;
    button.textContent = 'Sign in';
  }, true);

  document.querySelector('#report-form').addEventListener('submit', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (adminSession) return;
    const formElement = event.currentTarget;
    if (!formElement.reportValidity()) return;
    const form = new FormData(formElement);
    const photoFile = capturedPhoto ? capturedPhoto.file : null;
    const geo = capturedPhoto ? capturedPhoto.geo : null;
    const button = formElement.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Submitting…';
    const basePayload = {
      title: form.get('title').trim(),
      park: form.get('park').trim(),
      category: form.get('category'),
      location: form.get('location').trim(),
      description: form.get('description').trim(),
      status: 'Open'
    };
    const insertPayload = (geo && supportsGeoColumns)
      ? {
          ...basePayload,
          latitude: geo.latitude,
          longitude: geo.longitude,
          geo_accuracy: Number.isFinite(geo.accuracy) ? geo.accuracy : null,
          photo_captured_at: geo.capturedAt
        }
      : basePayload;

    let { data, error } = await client.from('complaints').insert(insertPayload).select('id').single();
    if (error && geo && supportsGeoColumns && isMissingGeoColumnError(error)) {
      supportsGeoColumns = false;
      ({ data, error } = await client.from('complaints').insert(basePayload).select('id').single());
    }
    if (error) {
      window.alert('The complaint could not be saved. Please try again.');
    } else {
      let contactFailed = false;
      const email = form.get('email').trim();
      if (email) {
        const result = await client.from('complaint_contacts').insert({ complaint_id: data.id, email });
        contactFailed = Boolean(result.error);
      }
      let photoFailed = false;
      if (photoFile && photoFile.size) {
        const path = `${crypto.randomUUID()}.jpg`;
        const uploaded = await client.storage.from('complaint-photos').upload(path, photoFile, { contentType: 'image/jpeg', upsert: false });
        if (uploaded.error) photoFailed = true;
        else {
          const attached = await client.rpc('attach_complaint_photo', { target_complaint_id: data.id, target_photo_path: path });
          photoFailed = Boolean(attached.error);
        }
      }
      const matchInfo = window.parkCarePriority
        ? window.parkCarePriority.findMatches({ ...basePayload, latitude: geo?.latitude, longitude: geo?.longitude }, reports)
        : { matches: [], sameParkCount: 0, reasons: [] };
      formElement.reset();
      clearCapturedPhoto();
      await loadReports();
      const hasPriorityAlert = !photoFailed && !contactFailed && (matchInfo.matches.length > 0 || matchInfo.sameParkCount >= 2);
      const toastMsg = photoFailed
        ? 'Complaint saved, but the photo could not be uploaded.'
        : contactFailed
          ? 'Complaint saved. The update email could not be saved; please contact the parks team directly.'
          : hasPriorityAlert
            ? `Priority alert: Multiple reports match ${basePayload.park} (${matchInfo.reasons.join(', ') || 'same park'}). Prioritized to resolve first!`
            : 'Your complaint was submitted. Thanks for caring for your park!';
      showToast(toastMsg);
      if (hasPriorityAlert) {
        window.alert(`Priority Alert: Multiple users have reported issues for ${basePayload.park} (${matchInfo.reasons.join(', ') || 'same park'}). This issue has been marked as a Priority Issue to be resolved first.`);
      }
      document.querySelector('#reports').scrollIntoView({ behavior: 'smooth' });
    }
    button.disabled = false;
    button.textContent = 'Submit community report';
  }, true);

  const adminCameraDialog = document.querySelector('#admin-camera-dialog');
  const adminCameraSubtitle = document.querySelector('#admin-camera-subtitle');
  let activeResolvedTarget = null;

  const adminCamera = createLiveGeoCameraController(
    {
      stage: document.querySelector('#admin-camera-stage'),
      video: document.querySelector('#admin-camera-video'),
      gpsDot: document.querySelector('#admin-camera-gps-dot'),
      gpsText: document.querySelector('#admin-camera-gps-text'),
      timeText: document.querySelector('#admin-camera-time-text'),
      captureBtn: document.querySelector('#admin-capture-photo'),
      switchBtn: document.querySelector('#admin-switch-camera'),
      closeBtn: document.querySelector('#admin-close-camera'),
      statusBox: document.querySelector('#admin-camera-status'),
      statusText: document.querySelector('#admin-camera-status-text'),
      retryGpsBtn: document.querySelector('#admin-retry-gps')
    },
    {
      getHeaderLabel: () => {
        const parkName = activeResolvedTarget?.park?.trim();
        return parkName ? `Park Care · Resolved · ${parkName.slice(0, 26)}` : 'Park Care · Resolved Geo-Tag';
      },
      onCaptured: async ({ file, geo, setButtonText }) => {
        if (!activeResolvedTarget || !adminSession) return;
        const target = activeResolvedTarget;
        setButtonText('Uploading photo…');

        const path = `${crypto.randomUUID()}.jpg`;
        const uploaded = await client.storage.from('resolved-photos').upload(path, file, { contentType: 'image/jpeg', upsert: false });
        if (uploaded.error) {
          const msg = uploaded.error.message || 'Could not upload the completion photo.';
          throw new Error(`${msg} Make sure you have run the updated supabase-setup.sql in Supabase SQL Editor.`);
        }

        const updatePayload = supportsResolvedGeoColumns
          ? {
              resolved_photo_path: path,
              resolved_latitude: geo.latitude,
              resolved_longitude: geo.longitude,
              resolved_geo_accuracy: Number.isFinite(geo.accuracy) ? geo.accuracy : null,
              resolved_location_name: geo.locationName || null,
              resolved_photo_captured_at: geo.capturedAt
            }
          : { resolved_photo_path: path };

        let { error } = await client.from('complaints').update(updatePayload).eq('id', target.id);
        if (error && supportsResolvedGeoColumns && isMissingResolvedGeoError(error)) {
          supportsResolvedGeoColumns = false;
          ({ error } = await client.from('complaints').update({ resolved_photo_path: path }).eq('id', target.id));
        }
        if (error) {
          await client.storage.from('resolved-photos').remove([path]);
          const msg = isMissingResolvedPhotoError(error)
            ? 'Database column missing. Run the updated supabase-setup.sql in Supabase SQL Editor.'
            : (error.message || 'The completion photo could not be saved.');
          throw new Error(msg);
        }

        if (target.resolved_photo_path && target.resolved_photo_path !== path) {
          await client.storage.from('resolved-photos').remove([target.resolved_photo_path]);
          await client.storage.from('complaint-photos').remove([target.resolved_photo_path]);
        }
        supportsResolvedPhotoColumn = true;
        adminCamera.stop();
        adminCameraDialog.close();
        activeResolvedTarget = null;
        await loadReports();
        showToast('Geo-tagged completion photo uploaded!');
      }
    }
  );

  document.querySelector('#admin-camera-close-x').addEventListener('click', () => {
    adminCameraDialog.close();
  });
  document.querySelector('#admin-close-camera').addEventListener('click', () => {
    adminCameraDialog.close();
  });
  adminCameraDialog.addEventListener('click', event => {
    if (event.target === adminCameraDialog) adminCameraDialog.close();
  });
  adminCameraDialog.addEventListener('close', () => {
    adminCamera.stop();
    adminCamera.hideStatus();
    activeResolvedTarget = null;
  });
  window.addEventListener('pagehide', () => {
    adminCamera.stop();
  });

  document.querySelector('#admin-list').addEventListener('change', async event => {
    const select = event.target.closest('select[data-report-id]');
    if (!select || !adminSession) return;
    select.disabled = true;
    const nextStatus = select.value;
    const reportId = select.dataset.reportId;
    const { data: resolvedCount, error } = nextStatus === 'Resolved'
      ? await client.rpc('resolve_complaint_group', { target_id: reportId })
      : await client.from('complaints').update({ status: nextStatus }).eq('id', reportId);
    if (error) {
      const message = nextStatus === 'Resolved' && error.code === 'PGRST202'
        ? 'Run the updated supabase-setup.sql in the Supabase SQL Editor to enable group resolution.'
        : 'The status could not be updated. Please try again.';
      window.alert(message);
      const report = reports.find(r => r.id === reportId);
      if (report) select.value = report.status;
      select.disabled = false;
    } else {
      await loadReports();
      select.disabled = false;
      showToast(resolvedCount > 1
        ? `${resolvedCount} matching reports marked Resolved.`
        : `Status updated to ${nextStatus}.`);
    }
  });

  document.querySelector('#admin-list').addEventListener('click', async event => {
    const captureBtn = event.target.closest('button[data-capture-resolved-for]');
    if (captureBtn && adminSession) {
      const target = reports.find(r => r.id === captureBtn.dataset.captureResolvedFor);
      if (!target || target.status !== 'Resolved') return;
      activeResolvedTarget = target;
      adminCameraSubtitle.textContent = `For "${target.title}" (${target.park})`;
      adminCameraDialog.showModal();
      adminCamera.start();
      return;
    }

    const deleteBtn = event.target.closest('button[data-delete-report-id]');
    if (!deleteBtn || !adminSession) return;
    const reportId = deleteBtn.dataset.deleteReportId;
    const target = reports.find(r => r.id === reportId);
    if (!target || target.status !== 'Resolved') return;
    if (!target.resolved_photo_path) {
      window.alert('You must capture and upload a live geo-tagged completion photo before deleting this resolved issue.');
      return;
    }

    const similar = window.parkCarePriority ? window.parkCarePriority.findSimilarForDeletion(target, reports) : [];
    const confirmMsg = similar.length
      ? `Delete resolved issue "${target.title}" and ${similar.length} similar ${similar.length === 1 ? 'issue' : 'issues'} from the same location/problem permanently? This cannot be undone.`
      : `Delete resolved issue "${target.title}" permanently? This cannot be undone.`;
    if (!window.confirm(confirmMsg)) return;

    deleteBtn.disabled = true;
    const prevLabel = deleteBtn.textContent;
    deleteBtn.textContent = 'Deleting…';

    const allToDelete = [target, ...similar];
    const allIds = allToDelete.map(r => r.id);
    let { data, error } = await client.from('complaints').delete().in('id', allIds).select('id');
    const deletedSet = new Set((data || []).map(row => row.id));

    // If strict RLS blocked deleting similar rows that weren't marked Resolved + photo yet, sync them first and finish deleting
    if (!error && deletedSet.has(target.id)) {
      const remainingIds = allIds.filter(id => !deletedSet.has(id));
      if (remainingIds.length) {
        await client.from('complaints').update({
          status: 'Resolved',
          resolved_photo_path: target.resolved_photo_path
        }).in('id', remainingIds);
        const retry = await client.from('complaints').delete().in('id', remainingIds).select('id');
        if (!retry.error && retry.data) {
          retry.data.forEach(row => deletedSet.add(row.id));
        }
      }
    }

    if (error || !deletedSet.has(target.id)) {
      const detail = error ? `${error.code ? `[${error.code}] ` : ''}${error.message}` : 'RLS policy blocked deletion.';
      window.alert(`Could not delete the issue (${detail}). Run the updated supabase-setup.sql in Supabase SQL Editor to allow admin deletes.`);
      deleteBtn.disabled = false;
      deleteBtn.textContent = prevLabel;
      return;
    }

    const deletedItems = allToDelete.filter(item => deletedSet.has(item.id));
    const complaintPhotoPaths = [...new Set(deletedItems.map(item => item.photo_path).filter(Boolean))];
    const resolvedPhotoPaths = [...new Set(deletedItems.map(item => item.resolved_photo_path).filter(Boolean))];
    if (complaintPhotoPaths.length) {
      await client.storage.from('complaint-photos').remove(complaintPhotoPaths);
    }
    if (resolvedPhotoPaths.length) {
      await client.storage.from('resolved-photos').remove(resolvedPhotoPaths);
      await client.storage.from('complaint-photos').remove(resolvedPhotoPaths);
    }
    await loadReports();
    const extraCount = deletedSet.size - 1;
    showToast(extraCount > 0 ? `Deleted resolved issue and ${extraCount} similar ${extraCount === 1 ? 'issue' : 'issues'}.` : 'Resolved issue deleted.');
  });

  async function signOutAdmin() {
    signOutButtons.forEach(button => { button.disabled = true; });
    try {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) {
        window.alert('Could not sign out. Please try again.');
        return;
      }
      setAdminSession(null);
      panel.classList.remove('visible');
      document.querySelector('#admin-list').replaceChildren();
      document.querySelector('#admin-email-label').textContent = '';
      adminLogin.focus();
      await loadReports();
    } finally {
      signOutButtons.forEach(button => { button.disabled = false; });
    }
  }
  signOutButtons.forEach(button => button.addEventListener('click', signOutAdmin));

  const { data: sessionData } = await client.auth.getSession();
  if (sessionData.session && await verifyAdmin(sessionData.session)) setAdminSession(sessionData.session);
  else if (sessionData.session) await client.auth.signOut();
  await loadReports();
})();
