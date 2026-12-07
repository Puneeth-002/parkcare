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
  let capturedPhoto = null; // { file, geo: { latitude, longitude, accuracy, altitude, capturedAt } }
  let activeStream = null;
  let geoWatchId = null;
  let clockTimer = null;
  let latestGeo = null;
  let currentFacingMode = 'environment';
  let cameraSessionToken = 0;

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

  function showCameraStatus(message, { isInfo = false, allowGpsRetry = false } = {}) {
    cameraStatusText.textContent = message;
    cameraStatus.classList.toggle('info', isInfo);
    retryGpsBtn.hidden = !allowGpsRetry;
    cameraStatus.classList.add('visible');
  }

  function hideCameraStatus() {
    cameraStatus.classList.remove('visible', 'info');
    cameraStatusText.textContent = '';
    retryGpsBtn.hidden = true;
  }

  function stopLiveCamera() {
    cameraSessionToken += 1;
    if (activeStream) {
      activeStream.getTracks().forEach(track => track.stop());
      activeStream = null;
    }
    cameraVideo.srcObject = null;
    if (geoWatchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(geoWatchId);
      geoWatchId = null;
    }
    if (clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    cameraStage.classList.remove('visible');
    capturePhotoBtn.disabled = true;
    cameraLauncher.hidden = false;
  }

  function clearCapturedPhoto() {
    stopLiveCamera();
    hideCameraStatus();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    capturedPhoto = null;
    photoPreview.classList.remove('visible');
    photoThumbnail.removeAttribute('src');
    photoGeoMeta.textContent = '';
  }

  function updateGpsHud(position) {
    latestGeo = {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
      altitude: position.coords.altitude
    };
    cameraGpsDot.className = 'gps-dot locked';
    const acc = Number.isFinite(latestGeo.accuracy) ? ` (±${Math.round(latestGeo.accuracy)} m)` : '';
    cameraGpsText.textContent = `${formatCoords(latestGeo.latitude, latestGeo.longitude)}${acc}`;
    hideCameraStatus();
  }

  function handleGpsError(error) {
    cameraGpsDot.className = 'gps-dot error';
    if (error && error.code === 1) {
      cameraGpsText.textContent = 'Location access denied';
      showCameraStatus('Location permission is needed to geo-tag your live photo. Allow location access in your browser, then tap Retry GPS.', { allowGpsRetry: true });
    } else if (error && error.code === 3) {
      cameraGpsText.textContent = 'GPS timed out';
      showCameraStatus('Could not get a GPS fix in time. Move to an open area or tap Retry GPS.', { allowGpsRetry: true });
    } else {
      cameraGpsText.textContent = 'GPS unavailable';
      showCameraStatus('Your device location is currently unavailable. Enable location services and tap Retry GPS.', { allowGpsRetry: true });
    }
  }

  function startGpsWatch() {
    if (!('geolocation' in navigator)) {
      cameraGpsDot.className = 'gps-dot error';
      cameraGpsText.textContent = 'GPS unsupported';
      showCameraStatus('This browser does not support geolocation, so live geo-tagged photos cannot be captured here.');
      return;
    }
    if (geoWatchId !== null) {
      navigator.geolocation.clearWatch(geoWatchId);
    }
    latestGeo = null;
    cameraGpsDot.className = 'gps-dot';
    cameraGpsText.textContent = 'Acquiring live GPS…';
    geoWatchId = navigator.geolocation.watchPosition(updateGpsHud, handleGpsError, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 0
    });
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

  async function startLiveCamera() {
    hideCameraStatus();
    if (!window.isSecureContext) {
      showCameraStatus('Live camera and GPS require HTTPS (or localhost).');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCameraStatus('This browser does not support live camera access.');
      return;
    }
    stopLiveCamera();
    const sessionToken = cameraSessionToken;
    cameraLauncher.hidden = true;
    cameraStage.classList.add('visible');
    capturePhotoBtn.disabled = true;

    const updateClock = () => {
      cameraTimeText.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
      if (sessionToken !== cameraSessionToken) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      activeStream = stream;
      cameraVideo.srcObject = stream;
      await cameraVideo.play();
      if (cameraVideo.readyState < 1 || !cameraVideo.videoWidth) {
        await new Promise(resolve => {
          cameraVideo.addEventListener('loadedmetadata', resolve, { once: true });
          setTimeout(resolve, 1500);
        });
      }
      if (sessionToken !== cameraSessionToken) return;
      capturePhotoBtn.disabled = false;

      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (sessionToken !== cameraSessionToken) return;
        const videoInputs = devices.filter(d => d.kind === 'videoinput');
        switchCameraBtn.hidden = videoInputs.length < 2;
      }
    } catch (error) {
      if (sessionToken !== cameraSessionToken) return;
      stopLiveCamera();
      const denied = error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError');
      showCameraStatus(denied
        ? 'Camera permission was denied. Allow camera access in your browser settings and try again.'
        : 'Could not start the camera. Make sure a camera is connected and not in use by another app.');
    }
  }

  async function renderGeoTaggedJpeg(geo, capturedDate) {
    const srcW = cameraVideo.videoWidth;
    const srcH = cameraVideo.videoHeight;
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(cameraVideo, 0, 0, width, height);

    // Burn a crisp live geo-tag watermark along the bottom edge
    const barHeight = Math.max(54, Math.round(height * 0.12));
    const padX = Math.max(12, Math.round(width * 0.02));
    const fontSize = Math.max(11, Math.round(barHeight * 0.27));
    ctx.fillStyle = 'rgba(15, 29, 21, 0.78)';
    ctx.fillRect(0, height - barHeight, width, barHeight);

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${fontSize}px "DM Sans", system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const topY = height - barHeight + barHeight * 0.34;
    const botY = height - barHeight + barHeight * 0.68;

    const parkInput = document.querySelector('#park')?.value.trim();
    const headerLeft = parkInput ? `Park Care · ${parkInput.slice(0, 32)}` : 'Park Care · Live Geo-Tagged Photo';
    ctx.textAlign = 'left';
    ctx.fillText(headerLeft, padX, topY);

    ctx.textAlign = 'right';
    ctx.fillText(capturedDate.toLocaleString(), width - padX, topY);

    ctx.fillStyle = '#cde6d2';
    ctx.font = `600 ${Math.max(10, Math.round(fontSize * 0.9))}px "DM Sans", system-ui, sans-serif`;
    const acc = Number.isFinite(geo.accuracy) ? ` (±${Math.round(geo.accuracy)} m)` : '';
    ctx.textAlign = 'left';
    ctx.fillText(`GPS: ${formatCoords(geo.latitude, geo.longitude)}${acc}`, padX, botY);

    ctx.textAlign = 'right';
    ctx.fillText(`UTC ${capturedDate.toISOString().replace('T', ' ').slice(0, 19)}Z`, width - padX, botY);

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

  openCameraBtn.addEventListener('click', startLiveCamera);
  closeCameraBtn.addEventListener('click', () => {
    stopLiveCamera();
    hideCameraStatus();
  });
  switchCameraBtn.addEventListener('click', () => {
    currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
    startLiveCamera();
  });
  retryGpsBtn.addEventListener('click', startGpsWatch);

  capturePhotoBtn.addEventListener('click', async () => {
    if (!activeStream || cameraVideo.readyState < 2 || !cameraVideo.videoWidth) return;
    capturePhotoBtn.disabled = true;
    const prevLabel = capturePhotoBtn.textContent;

    if (!latestGeo) {
      capturePhotoBtn.textContent = 'Getting live GPS…';
      try {
        const position = await getSingleGpsFix();
        updateGpsHud(position);
      } catch (err) {
        handleGpsError(err);
        capturePhotoBtn.textContent = prevLabel;
        capturePhotoBtn.disabled = false;
        return;
      }
    }

    capturePhotoBtn.textContent = 'Tagging photo…';
    try {
      const capturedDate = new Date();
      const geoSnapshot = { ...latestGeo, capturedAt: capturedDate.toISOString() };
      const file = await renderGeoTaggedJpeg(geoSnapshot, capturedDate);
      if (file.size > 5 * 1024 * 1024) {
        showCameraStatus('Captured image exceeded 5 MB. Please try capturing again.');
        capturePhotoBtn.textContent = prevLabel;
        capturePhotoBtn.disabled = false;
        return;
      }
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(file);
      capturedPhoto = { file, geo: geoSnapshot };

      photoThumbnail.src = previewUrl;
      photoName.textContent = `Live geo-tagged photo (${Math.round(file.size / 1024)} KB)`;
      const acc = Number.isFinite(geoSnapshot.accuracy) ? ` · ±${Math.round(geoSnapshot.accuracy)} m` : '';
      photoGeoMeta.textContent = `${formatCoords(geoSnapshot.latitude, geoSnapshot.longitude)}${acc} · ${capturedDate.toLocaleString()}`;
      photoPreview.classList.add('visible');

      stopLiveCamera();
      hideCameraStatus();
    } catch {
      showCameraStatus('Could not capture the photo. Please try again.');
    } finally {
      capturePhotoBtn.textContent = prevLabel;
      if (activeStream) capturePhotoBtn.disabled = false;
    }
  });

  useGpsLocationBtn.addEventListener('click', () => {
    if (!capturedPhoto) return;
    const locationInput = document.querySelector('#location');
    const coords = `${capturedPhoto.geo.latitude.toFixed(6)}, ${capturedPhoto.geo.longitude.toFixed(6)}`;
    const existing = locationInput.value.trim();
    if (!existing) {
      locationInput.value = coords;
    } else if (!existing.includes(coords)) {
      locationInput.value = `${existing} (${coords})`;
    }
    locationInput.focus();
  });

  retakePhotoBtn.addEventListener('click', () => {
    startLiveCamera();
  });

  removePhotoBtn.addEventListener('click', clearCapturedPhoto);

  window.addEventListener('pagehide', stopLiveCamera);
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
  const reportLink = document.querySelector('a[href="#issue"]');

  function setAdminSession(session) {
    adminSession = session;
    const signedIn = Boolean(session);
    if (signedIn) stopLiveCamera();
    adminLogin.hidden = signedIn;
    headerSignOut.hidden = !signedIn;
    issuePanel.hidden = signedIn;
    reportLink.hidden = signedIn;
    issuePanel.parentElement.classList.toggle('admin-board', signedIn);
  }
  let supportsGeoColumns = true;
  reports = [];
  render();
  updateStats();

  function isMissingGeoColumnError(error) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return error.code === '42703' || error.code === 'PGRST204' || msg.includes('latitude') || msg.includes('longitude') || msg.includes('geo_accuracy') || msg.includes('photo_captured_at');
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
    async function fetchAll(withGeo) {
      const rows = [];
      let error = null;
      const publicCols = withGeo
        ? 'id,title,park,location,category,description,status,created_at,latitude,longitude,geo_accuracy,photo_captured_at'
        : 'id,title,park,location,category,description,status,created_at';
      const adminCols = withGeo
        ? 'id,title,park,location,category,description,status,created_at,latitude,longitude,geo_accuracy,photo_captured_at,photo_path,complaint_contacts(email)'
        : 'id,title,park,location,category,description,status,created_at,photo_path,complaint_contacts(email)';
      for (let offset = 0; ; offset += 1000) {
        const query = client.from('complaints').select(adminSession ? adminCols : publicCols).order('created_at', { ascending: false });
        const page = await query.range(offset, offset + 999);
        if (page.error) { error = page.error; break; }
        rows.push(...(page.data || []));
        if (!page.data || page.data.length < 1000) break;
      }
      return { rows, error };
    }

    let { rows, error } = await fetchAll(supportsGeoColumns);
    if (error && supportsGeoColumns && isMissingGeoColumnError(error)) {
      supportsGeoColumns = false;
      ({ rows, error } = await fetchAll(false));
    }
    if (error) {
      document.querySelector('#report-list').innerHTML = '<div class="empty">Could not load shared reports. Check the Supabase setup.</div>';
      document.querySelector('#admin-list').innerHTML = adminSession ? `<div class="admin-error">${esc(error.message)}</div>` : '';
      return;
    }
    reports = rows.map(row => ({ ...row, date: friendlyDate(row.created_at) }));
    render();
    updateStats();
    await renderAdmin();
  }

  async function renderAdmin() {
    if (!adminSession) return;
    panel.classList.add('visible');
    document.querySelector('#admin-email-label').textContent = adminSession.user.email || '';
    document.querySelector('#admin-count').textContent = `${reports.length} ${reports.length === 1 ? 'complaint' : 'complaints'}`;
    document.querySelector('#admin-list').innerHTML = reports.length ? (await Promise.all(reports.map(async r => {
      const contact = Array.isArray(r.complaint_contacts) ? r.complaint_contacts[0] : r.complaint_contacts;
      let photo = '';
      if (r.photo_path) {
        const { data } = await client.storage.from('complaint-photos').createSignedUrl(r.photo_path, 3600);
        if (data?.signedUrl) photo = `<p><a href="${esc(data.signedUrl)}" target="_blank" rel="noopener">View live geo-tagged photo</a></p>`;
      }
      const hasGeo = typeof r.latitude === 'number' && typeof r.longitude === 'number' && Number.isFinite(r.latitude) && Number.isFinite(r.longitude);
      const geoInfo = hasGeo
        ? `<p><a class="admin-geo-link" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(r.latitude.toFixed(6))}&mlon=${encodeURIComponent(r.longitude.toFixed(6))}#map=17/${encodeURIComponent(r.latitude.toFixed(6))}/${encodeURIComponent(r.longitude.toFixed(6))}" target="_blank" rel="noopener">GPS: ${esc(formatCoords(r.latitude, r.longitude))}</a>${Number.isFinite(r.geo_accuracy) ? ` (±${Math.round(r.geo_accuracy)} m)` : ''}</p>`
        : '';
      return `<article class="admin-report"><div><strong>${esc(r.title)}</strong><p>${esc(r.park)}${r.location ? ' · ' + esc(r.location) : ''} · ${esc(r.category)} · ${esc(r.date)}</p><p>${esc(r.description)}</p>${geoInfo}<small>Reporter email: ${contact?.email ? esc(contact.email) : 'Not provided'}</small>${photo}</div><label><span class="sr-only">Update status for ${esc(r.title)}</span><select data-report-id="${esc(r.id)}" aria-label="Update status for ${esc(r.title)}"><option ${r.status === 'Open' ? 'selected' : ''}>Open</option><option ${r.status === 'In progress' ? 'selected' : ''}>In progress</option><option ${r.status === 'Resolved' ? 'selected' : ''}>Resolved</option></select></label></article>`;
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
      formElement.reset();
      clearCapturedPhoto();
      await loadReports();
      const toast = document.querySelector('#toast');
      toast.textContent = photoFailed ? 'Complaint saved, but the photo could not be uploaded.' : contactFailed ? 'Complaint saved. The update email could not be saved; please contact the parks team directly.' : 'Your complaint was submitted. Thanks for caring for your park!';
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 4500);
      document.querySelector('#reports').scrollIntoView({ behavior: 'smooth' });
    }
    button.disabled = false;
    button.textContent = 'Submit community report';
  }, true);

  document.querySelector('#admin-list').addEventListener('change', async event => {
    const select = event.target.closest('select[data-report-id]');
    if (!select || !adminSession) return;
    select.disabled = true;
    const { error } = await client.from('complaints').update({ status: select.value }).eq('id', select.dataset.reportId);
    if (error) {
      window.alert('The status could not be updated. Please try again.');
      select.disabled = false;
    } else {
      await loadReports();
    }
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
