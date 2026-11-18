  // ---------- what made an image: the viewer's prompt and settings, and "Use these settings" ----------
  // GET /ps5sd/v1/gallery/info/<name>: the parameters saved with the file (A1111's text, which other tools
  // read too) and sd.cpp's JSON of the request in it (sdcpp). Files saved before 0.9.0 and upscales have none.
  var infoCache = {};

  // The engine's sdcpp.generation/v1 (prompt, negative_prompt, sample_params) next to the fields
  // the viewer reads (prompt.positive/negative, sampling), which images from older engines already
  // have. Only adds what is missing, so old metadata is used as it is.
  function withOldInfoFields(d) {
    var j = d && d.sdcpp;
    if (!j || typeof j !== 'object') return d;
    if (typeof j.prompt === 'string' || (j.prompt == null && j.negative_prompt != null)) {
      j.prompt = { positive: j.prompt || '', negative: j.negative_prompt || '' };
    }
    var sp = j.sample_params;
    if (!j.sampling && sp && typeof sp === 'object') {
      j.sampling = {
        steps: sp.sample_steps, method: sp.sample_method, scheduler: sp.scheduler,
        guidance: sp.guidance || {}, eta: sp.eta, flow_shift: sp.flow_shift
      };
    }
    var ls = j.loras || [];
    for (var i = 0; i < ls.length; i++) {
      if (ls[i] && !ls[i].name && ls[i].path) ls[i].name = baseName(ls[i].path);
    }
    return d;
  }

  function round2(x) { return Math.round(Number(x) * 100) / 100; }

  function baseName(path) { return String(path || '').split('/').pop(); }

  // A LoRA's name without its extension: images from other tools name it "skin" or "skin.safetensors".
  function loraStem(name) { return String(name || '').replace(/\.(safetensors|gguf|ckpt|pt)$/i, ''); }

  // The model file of a request: the diffusion model (FLUX, Wan, Z-Image), else the checkpoint.
  function infoModel(j) {
    var m = j.models || {};
    return m.diffusion_model || m.model || '';
  }

  // Ref Boost and Ref Strength of a Krea2 edit, from the request's ref_image_args (Ref Strength
  // from the starting noise it was sent as: 0.999 - 0.029 x Ref Strength; none sent: 0, a redraw
  // from pure noise). Null for an image made without a reference.
  function refInfo(j) {
    var ra = String(j.ref_image_args || '');
    var rb = /(?:^|,)ref_boost=([0-9.]+)/.exec(ra), es = /(?:^|,)edit_strength=([0-9.]+)/.exec(ra);
    if (!rb) return null;
    return {
      boost: round2(rb[1]),
      keep: es ? round2(Math.max(0, Math.min(1, (0.999 - parseFloat(es[1])) / 0.029))) : 0,
      face: /(?:^|,)ref_boost_mask=/.test(ra) || !!(j.machete_masks && j.machete_masks.boost),
      mask: !!(j.machete_masks && j.machete_masks.mask)
    };
  }

  // An edit whose masks were kept: the red and green layers (machete_masks), or the green as the
  // Ref Boost grid of its request.
  function hasMasks(j) {
    var mm = j.machete_masks;
    return !!(mm && (mm.mask || mm.boost)) || /(?:^|,)ref_boost_mask=/.test(String(j.ref_image_args || ''));
  }

  // "Use its mask": only the masks of the image in the viewer, onto the start image in the Create
  // tab; with none loaded yet, onto the next one (Edit on the same photo, or Start from an image).
  function useMask() {
    var it = lbItem();
    var d = it ? infoCache[it.name] : null;
    var j = d && d.sdcpp;
    if (!j || !hasMasks(j)) return;
    var msg = restoreMasks(j);
    closeLb();
    setView('create');
    if (st.init) setMode('edit');
    toast(msg.replace(/^ /, '') || 'Its mask is back on the start image.', 7000);
  }

  // One line: build · model · size · steps · CFG · sampler · seed · Ref Boost · LoRAs · hires · frames.
  function settingsLine(j) {
    var s = j.sampling || {}, g = s.guidance || {}, bits = [];
    if (j.ps5sd && j.ps5sd.build) bits.push(String(j.ps5sd.build));
    if (j.ps5sd && j.ps5sd.preset) bits.push('preset ' + j.ps5sd.preset);
    if (infoModel(j)) bits.push(infoModel(j));
    if (j.ps5sd && j.ps5sd.seconds > 0) bits.push(took(j.ps5sd.seconds));
    bits.push(j.width + '×' + j.height);
    bits.push(s.steps + (s.steps === 1 ? ' step' : ' steps'), 'CFG ' + round2(g.txt_cfg));
    if (s.method) bits.push(s.method + (s.scheduler ? ' ' + s.scheduler : ''));
    if (j.clip_skip > 0) bits.push('CLIP skip ' + j.clip_skip);
    bits.push('seed ' + j.seed);
    var r = refInfo(j);
    if (r) {
      bits.push('Ref Boost ' + r.boost + (r.face ? ' (face painted)' : ''),
        'Ref Strength ' + r.keep + (r.keep > 0 ? ' (starts from the photo)' : ' (redraw)'));
      if (r.mask) bits.push('red mask');
    }
    var ls = j.loras || [];
    for (var i = 0; i < ls.length; i++) bits.push('LoRA ' + ls[i].name + ' ' + round2(ls[i].multiplier));
    if (j.hires && j.hires.enabled) bits.push('hires ×' + round2(j.hires.scale));
    if (j.video) bits.push(j.video.frame_count + ' frames, ' + j.video.fps + ' fps');
    return bits.join(' · ');
  }

  // How long the generation took (patches/sdcpp/0074): "took 52.3 s", "took 2 min 5 s".
  function took(secs) {
    secs = Number(secs);
    if (secs < 60) return 'took ' + (Math.round(secs * 10) / 10) + ' s';
    var s = Math.round(secs);
    return 'took ' + Math.floor(s / 60) + ' min' + (s % 60 ? ' ' + (s % 60) + ' s' : '');
  }

  function drawLbInfo(it) {
    var data = infoCache[it.name];
    if (data === undefined) {
      infoCache[it.name] = null;   // asked
      show('lb-info', false);
      $('lb').className = 'lb';
      req('GET', '/ps5sd/v1/gallery/info/' + encodeURIComponent(it.name), null, function (code, d) {
        infoCache[it.name] = code === 200 && d ? withOldInfoFields(d) : {};
        var cur = st.lb >= 0 ? lbItem() : null;
        if (cur && cur.name === it.name) drawLbInfo(cur);
      });
      return;
    }
    var j = data && data.sdcpp;
    var has = !!(j || (data && data.prompt));
    var labelled = drawLbLabel(it);
    show('lb-info', has || labelled, 'flex');
    $('lb').className = has || labelled ? 'lb withinfo' : 'lb';
    show('lb-text', has);
    show('lb-copy', has, 'flex');
    show('lb-use', !!j, 'inline-block');
    show('lb-mask', !!(j && hasMasks(j)), 'inline-block');
    if (!has) return;
    var neg = j && j.prompt ? j.prompt.negative || '' : '';
    text($('lb-prompt'), j && j.prompt ? j.prompt.positive : data.prompt);
    text($('lb-neg'), neg ? 'Negative: ' + neg : '');
    show('lb-neg', !!neg);
    show('lb-cn', !!neg, 'inline-block');
    text($('lb-set'), j ? settingsLine(j) : '');
  }

  // The name and the tags of the image in the viewer (13b), a tag a button that filters the gallery by it.
  // False when it has neither.
  function drawLbLabel(it) {
    var box = $('lb-lab');
    clear(box);
    var tags = it.tags || [];
    if (it.title) box.appendChild(el('span', 'lb-name', it.title));
    for (var i = 0; i < tags.length; i++) {
      (function (tag) {
        var b = el('button', 'ltag', '#' + tag);
        b.type = 'button';
        b.title = 'The images tagged ' + tag;
        b.onclick = function () { closeLb(); setView('gallery'); setGallerySearchNow('#' + tag); };
        box.appendChild(b);
      })(tags[i]);
    }
    var on = !!(it.title || tags.length);
    show('lb-lab', on, 'flex');
    return on;
  }

  // What made the image in the viewer as text: the prompt, the negative prompt, or all of it as A1111
  // writes it (which other tools read when it is pasted), without sd.cpp's JSON at the end.
  function copyInfo(which) {
    var it = lbItem();
    var d = it ? infoCache[it.name] : null;
    if (!d) return;
    var j = d.sdcpp;
    if (which === 'prompt') copyText(j && j.prompt ? j.prompt.positive || '' : d.prompt || '', 'The prompt');
    else if (which === 'negative') copyText(j && j.prompt ? j.prompt.negative || '' : '', 'The negative prompt');
    else copyText(String(d.parameters || d.prompt || '').replace(/,\s*SDCPP:\s*\{[\s\S]*$/, ''), 'The settings');
  }

  // Sends the current lightbox image or video directly to the paired Telegram companion bot.
  function sendToTelegram() {
    var it = lbItem();
    if (!it || !it.name) return;
    toast('Sending ' + it.name + ' to Telegram companion...');
    var info = infoCache[it.name];
    var j = info && info.sdcpp;
    var caption = j && j.prompt ? j.prompt.positive : (info && info.prompt ? info.prompt : (it.title || it.name));
    req('POST', '/ps5sd/v1/app/companion/send', { file: it.name, caption: caption }, function (code, data) {
      if (code === 200 && data && data.ok) {
        toast('Sent to Telegram companion bot successfully.');
      } else {
        toast((data && (data.message || data.error)) || 'Could not send to Telegram (check bot setup in Settings).', 6000);
      }
    });
  }

  // The prompt and the settings of the image in the viewer into the Create tab. The model stays: it
  // says so when the image was made with another one.
  function useSettings() {
    var it = lbItem();
    var d = it ? infoCache[it.name] : null;
    var j = d && d.sdcpp;
    if (!j) return;
    var s = j.sampling || {}, g = s.guidance || {}, hr = j.hires;
    var loras = [], missing = [];
    var ls = j.loras || [];
    for (var i = 0; i < ls.length; i++) {
      if (ls[i].is_high_noise) continue;
      var path = '';
      for (var k = 0; k < (loraList || []).length; k++) if (loraStem(baseName(loraList[k].path)) === loraStem(ls[i].name)) path = loraList[k].path;
      if (path) loras.push({ path: path, m: Number(ls[i].multiplier) || 0 }); else missing.push(ls[i].name);
    }
    // Ref Boost and Ref Strength of a Krea2 edit. Ref Strength goes back to 0 for an image that
    // has none, so a value left in the form does not quietly start the next edit from the photo.
    var ri = refInfo(j);
    var refBoost = ri ? ri.boost : undefined;
    var refKeep = ri ? ri.keep : 0;
    $('prompt').value = j.prompt ? j.prompt.positive || '' : '';
    $('neg').value = j.prompt ? j.prompt.negative || '' : '';
    negShow(!!$('neg').value);
    setForm({
      w: j.width, h: j.height, steps: s.steps, cfg: round2(g.txt_cfg),
      sampler: s.method || 'default', scheduler: s.scheduler || 'default', clip: j.clip_skip, seed: j.seed, loras: loras,
      refBoost: refBoost !== undefined ? refBoost : num('ref-boost', 1, 0.01, 100),
      refKeep: refKeep,
      hr: hr && hr.enabled ? { on: true, up: hr.upscaler, scale: round2(hr.scale), steps: hr.steps, den: round2(hr.denoising_strength) } : null
    });
    if (j.video) {
      $('frames').value = j.video.frame_count;
      $('fps').value = j.video.fps;
    }
    var masks = restoreMasks(j);
    if (!st.video && st.mode !== 'guide' && !st.init) setMode('image');
    persist();
    closeLb();
    setView('create');
    // the model it was made with, when that is not the loaded one
    var file = infoModel(j), m = st.mdl && st.mdl.loaded ? findModel(st.mdl.loaded) : null;
    var other = file && m && JSON.stringify(m).indexOf(file) < 0;
    toast('The settings of ' + it.name + ' are in the form.' + masks +
      (other ? ' It was made with ' + file + '; the same seed gives the same image only with that model.' : '') +
      (missing.length ? ' Not installed: ' + missing.join(', ') + '.' : ''), other || missing.length ? 9000 : 4000);
  }

  // A PNG's tEXt "parameters" (what made it), from its base64 or data URL; '' when it has none.
  function pngParameters(b64) {
    var s;
    try { s = atob(String(b64).replace(/^data:[^,]*,/, '')); } catch (e) { return ''; }
    var at = 8;
    while (at + 8 <= s.length) {
      var len = s.charCodeAt(at) * 16777216 + (s.charCodeAt(at + 1) << 16) + (s.charCodeAt(at + 2) << 8) + s.charCodeAt(at + 3);
      var type = s.substr(at + 4, 4);
      if (type === 'IEND') break;
      if (type === 'tEXt' && s.substr(at + 8, 11) === 'parameters\0') {
        var t = s.substr(at + 19, len - 11);
        try { return decodeURIComponent(escape(t)); } catch (e) { return t; }
      }
      at += 12 + len;
    }
    return '';
  }
