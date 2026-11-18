  // ---------- images made elsewhere into the gallery (tensor.art, A1111/Forge, ComfyUI, Civitai) ----------
  // "Add images" in the Gallery: each picked PNG, JPEG or WebP is saved like an image made here
  // (POST APP/gallery). What made it is read from the file (A1111's "parameters" text, tensor.art's
  // "generation_data", ComfyUI's "prompt" graph, or a JPEG/WebP's EXIF UserComment) and saved as
  // A1111's text with sd.cpp's JSON at the end (", SDCPP: {...}"), so the viewer shows its prompt and
  // settings and "Use these settings" works as for an image made here. A PNG keeps its own bytes
  // (its other chunks, a ComfyUI workflow too); a JPEG or WebP is turned into a PNG in the page.
  var impBusy = false;

  function impLatin1(u8, a, b) {
    var s = '';
    for (var i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(b, i + 8192)));
    return s;
  }

  function impUtf8(u8, a, b) {
    try { return new TextDecoder('utf-8').decode(u8.subarray(a, b)); } catch (e) {
      var s = impLatin1(u8, a, b);
      try { return decodeURIComponent(escape(s)); } catch (e2) { return s; }
    }
  }

  function impU32(u8, at) { return u8[at] * 16777216 + (u8[at + 1] << 16) + (u8[at + 2] << 8) + u8[at + 3]; }

  function impIsPng(u8) {
    return u8.length > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47;
  }

  // zlib data (zTXt, compressed iTXt) as text, with the browser's DecompressionStream; null without it.
  function impInflate(u8, cb) {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') { cb(null); return; }
    try {
      var ds = new DecompressionStream('deflate');
      new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer().then(function (buf) {
        cb(impUtf8(new Uint8Array(buf), 0, buf.byteLength));
      }, function () { cb(null); });
    } catch (e) { cb(null); }
  }

  // A PNG's text chunks ({keyword: text}), its size, and the chunks other than tEXt "parameters"
  // (which the server writes again with the settings read here) to cb.
  function impPngTexts(u8, cb) {
    var texts = {}, pending = 0, ended = false, keep = [], w = 0, h = 0;
    var at = 8;
    keep.push(u8.subarray(0, 8));
    function done() { if (ended && pending === 0) cb(texts, keep, w, h); }
    while (at + 12 <= u8.length) {
      var len = impU32(u8, at);
      var type = impLatin1(u8, at + 4, at + 8);
      var d0 = at + 8, d1 = d0 + len;
      if (d1 + 4 > u8.length) break;
      var drop = false;
      if (type === 'IHDR') { w = impU32(u8, d0); h = impU32(u8, d0 + 4); }
      if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        var z = d0;
        while (z < d1 && u8[z] !== 0) z++;
        var key = impLatin1(u8, d0, z);
        if (type === 'tEXt') {
          texts[key] = impUtf8(u8, z + 1, d1);
          if (key === 'parameters') drop = true;
        } else if (type === 'zTXt') {
          pending++;
          (function (k) { impInflate(u8.slice(z + 2, d1), function (t) { if (t !== null) texts[k] = t; pending--; done(); }); })(key);
        } else {
          var comp = u8[z + 1], p = z + 3;
          while (p < d1 && u8[p] !== 0) p++;          // language tag
          p++;
          while (p < d1 && u8[p] !== 0) p++;          // translated keyword
          p++;
          if (comp) {
            pending++;
            (function (k) { impInflate(u8.slice(p, d1), function (t) { if (t !== null) texts[k] = t; pending--; done(); }); })(key);
          } else texts[key] = impUtf8(u8, p, d1);
        }
      }
      if (!drop) keep.push(u8.subarray(at, d1 + 4));
      if (type === 'IEND') break;
      at = d1 + 4;
    }
    ended = true;
    done();
  }

  // A TIFF block's (EXIF's) UserComment, else its ImageDescription; '' with neither.
  function impExifText(u8, t0) {
    if (t0 + 8 > u8.length) return '';
    var le = u8[t0] === 0x49;
    function u16(o) { return le ? u8[t0 + o] | (u8[t0 + o + 1] << 8) : (u8[t0 + o] << 8) | u8[t0 + o + 1]; }
    function u32(o) { return le ? (u8[t0 + o] | (u8[t0 + o + 1] << 8) | (u8[t0 + o + 2] << 16)) + u8[t0 + o + 3] * 16777216 : impU32(u8, t0 + o); }
    var found = {};
    function ifd(off, depth) {
      if (!off || depth > 2 || t0 + off + 2 > u8.length) return;
      var n = u16(off);
      for (var i = 0; i < n; i++) {
        var e = off + 2 + i * 12;
        if (t0 + e + 12 > u8.length) return;
        var tag = u16(e), cnt = u32(e + 4), vo = cnt > 4 ? u32(e + 8) : e + 8;
        if (tag === 0x8769) ifd(u32(e + 8), depth + 1);
        else if ((tag === 0x9286 || tag === 0x010e) && t0 + vo + cnt <= u8.length) found[tag] = [t0 + vo, cnt];
      }
    }
    ifd(u32(4), 0);
    var uc = found[0x9286];
    if (uc && uc[1] > 8) {
      var head = impLatin1(u8, uc[0], uc[0] + 8), a = uc[0] + 8, b = uc[0] + uc[1];
      if (head.indexOf('UNICODE') === 0) {
        // UTF-16; A1111 writes it big-endian, some tools little-endian
        var bigEnd = u8[a] === 0 && u8[a + 1] !== 0, s = '';
        for (var k = a; k + 1 < b; k += 2) s += String.fromCharCode(bigEnd ? (u8[k] << 8) | u8[k + 1] : u8[k] | (u8[k + 1] << 8));
        return s.replace(/\u0000+$/, '');
      }
      return impUtf8(u8, a, b).replace(/\u0000+$/, '');
    }
    var de = found[0x010e];
    return de ? impUtf8(u8, de[0], de[0] + de[1]).replace(/\u0000+$/, '') : '';
  }

  // A JPEG's (APP1 "Exif") or WebP's ("EXIF" chunk) text; '' with none.
  function impOtherText(u8) {
    if (u8[0] === 0xff && u8[1] === 0xd8) {
      var at = 2;
      while (at + 4 <= u8.length && u8[at] === 0xff) {
        var mk = u8[at + 1], len = (u8[at + 2] << 8) | u8[at + 3];
        if (mk === 0xda) break;
        if (mk === 0xe1 && impLatin1(u8, at + 4, at + 10) === 'Exif\u0000\u0000') return impExifText(u8, at + 10);
        if (mk === 0xfe) return impUtf8(u8, at + 4, at + 2 + len);   // a JPEG comment
        at += 2 + len;
      }
      return '';
    }
    if (impLatin1(u8, 0, 4) === 'RIFF' && impLatin1(u8, 8, 12) === 'WEBP') {
      var p = 12;
      while (p + 8 <= u8.length) {
        var id = impLatin1(u8, p, p + 4);
        var n = u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | (u8[p + 7] * 16777216);
        if (id === 'EXIF') {
          var s = p + 8;
          if (impLatin1(u8, s, s + 6) === 'Exif\u0000\u0000') s += 6;
          return impExifText(u8, s);
        }
        p += 8 + n + (n & 1);
      }
    }
    return '';
  }

  // sd.cpp's sampler and scheduler names for A1111's and ComfyUI's.
  var IMP_SAMPLERS = {
    'euler a': 'euler_a', 'euler_ancestral': 'euler_a', 'euler': 'euler', 'heun': 'heun', 'dpm2': 'dpm2', 'dpm_2': 'dpm2',
    'dpm++ 2s a': 'dpm++2s_a', 'dpmpp_2s_ancestral': 'dpm++2s_a', 'dpm++ 2m': 'dpm++2m', 'dpmpp_2m': 'dpm++2m',
    'lcm': 'lcm', 'ddim': 'ddim_trailing', 'tcd': 'tcd', 'ipndm': 'ipndm', 'ipndm_v': 'ipndm_v', 'er_sde': 'er_sde', 'er sde': 'er_sde'
  };
  var IMP_SCHEDULERS = {
    'karras': 'karras', 'exponential': 'exponential', 'sgm uniform': 'sgm_uniform', 'sgm_uniform': 'sgm_uniform',
    'simple': 'simple', 'beta': 'beta', 'normal': 'discrete', 'discrete': 'discrete', 'align your steps': 'ays', 'ays': 'ays',
    'gits': 'gits', 'smoothstep': 'smoothstep', 'lcm': 'lcm'
  };

  function impSampler(name, sched) {
    var s = String(name || '').trim(), low = s.toLowerCase();
    var m = /^(.*?)\s+(karras|exponential|sgm uniform|simple|beta|normal)$/.exec(low);
    if (m && !sched) { sched = m[2]; low = m[1]; }
    var sc = String(sched || '').trim().toLowerCase();
    return {
      method: IMP_SAMPLERS[low] || (s ? s : ''),
      scheduler: sc && sc !== 'automatic' ? IMP_SCHEDULERS[sc] || sc : ''
    };
  }

  // The LoRAs of a prompt (<lora:name:weight>).
  function impPromptLoras(prompt) {
    var out = [], re = /<lora:([^:>]+)(?::([-0-9.]+))?[^>]*>/gi, m;
    while ((m = re.exec(prompt))) out.push({ name: m[1], multiplier: m[2] !== undefined ? Number(m[2]) : 1 });
    return out;
  }

  // A1111's text: the prompt, "Negative prompt: ...", and the last line of "Key: value, ..." settings.
  function impFromA1111(t) {
    t = String(t).replace(/,\s*SDCPP:\s*\{[\s\S]*$/, '').replace(/\s+$/, '');
    var lines = t.split('\n'), last = lines[lines.length - 1], kv = {};
    if (lines.length > 1 && /(^|,\s*)Steps:\s*\d/.test(last)) lines.pop(); else last = '';
    var body = lines.join('\n'), neg = '', ni = body.indexOf('\nNegative prompt:');
    if (body.indexOf('Negative prompt:') === 0) { neg = body.slice(16).trim(); body = ''; }
    else if (ni >= 0) { neg = body.slice(ni + 17).trim(); body = body.slice(0, ni); }
    var re = /\s*([\w \-\/]+):\s*("(?:\\.|[^"])*"|[^,]*)(?:,|$)/g, m;
    while ((m = re.exec(last)) && m[0]) kv[m[1].trim().toLowerCase()] = m[2].replace(/^"|"$/g, '').trim();
    var size = /^(\d+)x(\d+)$/.exec(kv.size || '');
    return {
      prompt: body.trim(), negative: neg,
      steps: Number(kv.steps) || 0, cfg: kv['cfg scale'] !== undefined ? Number(kv['cfg scale']) : null,
      sampler: kv.sampler || '', scheduler: kv['schedule type'] || kv.scheduler || '',
      seed: kv.seed !== undefined ? Number(kv.seed) : null,
      width: size ? Number(size[1]) : 0, height: size ? Number(size[2]) : 0,
      model: kv.model || '', clip: Number(kv['clip skip']) || 0,
      loras: impPromptLoras(body)
    };
  }

  function impPick(o, keys) {
    for (var i = 0; i < keys.length; i++) if (o && o[keys[i]] !== undefined && o[keys[i]] !== null && o[keys[i]] !== '') return o[keys[i]];
    return undefined;
  }

  // A flat JSON of the settings (tensor.art's "generation_data", Civitai's and others' meta).
  function impFromJson(o) {
    if (o && typeof o.params === 'object' && !o.prompt) o = o.params;
    var base = o.baseModel || o.base_model || {};
    var loras = [], ms = o.models || o.loras || o.resources || [];
    for (var i = 0; i < (ms.length || 0); i++) {
      var r = ms[i] || {};
      if (!/lora|lycoris/i.test(String(r.type || r.modelType || 'lora'))) continue;
      var nm = impPick(r, ['modelFileName', 'fileName', 'name', 'modelName', 'label']);
      if (nm) loras.push({ name: String(nm), multiplier: Number(impPick(r, ['weight', 'strength', 'multiplier'])) || 1 });
    }
    var prompt = String(impPick(o, ['prompt', 'positive', 'positivePrompt', 'prompt_text']) || '');
    if (!loras.length) loras = impPromptLoras(prompt);
    var size = /^(\d+)x(\d+)$/.exec(String(o.size || ''));
    var seed = impPick(o, ['seed', 'noise_seed']);
    return {
      prompt: prompt,
      negative: String(impPick(o, ['negativePrompt', 'negative_prompt', 'negative', 'negativePromptText']) || ''),
      steps: Number(impPick(o, ['steps', 'sampleSteps', 'sample_steps'])) || 0,
      cfg: impPick(o, ['cfgScale', 'cfg_scale', 'cfg', 'guidanceScale', 'guidance']) !== undefined ? Number(impPick(o, ['cfgScale', 'cfg_scale', 'cfg', 'guidanceScale', 'guidance'])) : null,
      sampler: String(impPick(o, ['samplerName', 'sampler_name', 'sampler', 'sampleMethod']) || ''),
      scheduler: String(impPick(o, ['scheduler', 'schedule', 'scheduleType', 'schedule_type']) || ''),
      seed: seed !== undefined ? Number(seed) : null,
      width: Number(impPick(o, ['width', 'w'])) || (size ? Number(size[1]) : 0),
      height: Number(impPick(o, ['height', 'h'])) || (size ? Number(size[2]) : 0),
      model: String(impPick(base, ['modelFileName', 'fileName', 'name', 'modelName']) || impPick(o, ['model', 'Model', 'modelName', 'ckpt_name']) || ''),
      clip: Number(impPick(o, ['clipSkip', 'clip_skip', 'Clip skip'])) || 0,
      loras: loras
    };
  }

  // ComfyUI's API graph ("prompt"): the sampler's settings, its two prompts, the model and LoRAs.
  function impFromComfy(g) {
    function node(link) { return Array.isArray(link) ? g[String(link[0])] : null; }
    function textOf(link, depth) {
      var n = node(link);
      if (!n || depth > 8) return '';
      var inp = n.inputs || {};
      var keys = ['text', 'text_g', 'prompt', 'string', 'value', 'text_positive', 'text_negative'];
      for (var i = 0; i < keys.length; i++) {
        var v = inp[keys[i]];
        if (typeof v === 'string') return v;
        if (Array.isArray(v)) { var t = textOf(v, depth + 1); if (t) return t; }
      }
      // a conditioning that passes through (ControlNet, combine, Flux guidance): its own conditioning
      var pass = ['conditioning', 'positive', 'conditioning_1', 'conditioning_to'];
      for (var k = 0; k < pass.length; k++) if (Array.isArray(inp[pass[k]])) return textOf(inp[pass[k]], depth + 1);
      return '';
    }
    function num(v, depth) {
      if (typeof v === 'number') return v;
      var n = node(v);
      if (!n || (depth || 0) > 4) return null;
      var inp = n.inputs || {};
      var keys = ['value', 'seed', 'noise_seed', 'int', 'float', 'number'];
      for (var i = 0; i < keys.length; i++) if (inp[keys[i]] !== undefined) return num(inp[keys[i]], (depth || 0) + 1);
      return null;
    }
    var out = { prompt: '', negative: '', steps: 0, cfg: null, sampler: '', scheduler: '', seed: null, width: 0, height: 0, model: '', clip: 0, loras: [] };
    for (var id in g) {
      if (!g.hasOwnProperty(id)) continue;
      var n = g[id] || {}, c = String(n.class_type || ''), inp = n.inputs || {};
      if (/^KSampler/.test(c) && !out.steps) {
        out.steps = num(inp.steps) || 0; out.cfg = num(inp.cfg);
        out.sampler = typeof inp.sampler_name === 'string' ? inp.sampler_name : '';
        out.scheduler = typeof inp.scheduler === 'string' ? inp.scheduler : '';
        out.seed = num(inp.seed !== undefined ? inp.seed : inp.noise_seed);
        out.prompt = textOf(inp.positive, 0); out.negative = textOf(inp.negative, 0);
      } else if (c === 'CFGGuider' || c === 'BasicGuider') {
        if (!out.prompt) out.prompt = textOf(inp.positive || inp.conditioning, 0);
        if (!out.negative && inp.negative) out.negative = textOf(inp.negative, 0);
        if (out.cfg === null && inp.cfg !== undefined) out.cfg = num(inp.cfg);
      } else if (c === 'KSamplerSelect' && !out.sampler) out.sampler = String(inp.sampler_name || '');
      else if (/Scheduler$/.test(c) && inp.steps !== undefined && !out.steps) {
        out.steps = num(inp.steps) || 0;
        if (typeof inp.scheduler === 'string') out.scheduler = inp.scheduler;
      } else if (c === 'RandomNoise' && out.seed === null) out.seed = num(inp.noise_seed);
      else if (/LatentImage/.test(c) && inp.width !== undefined && !out.width) { out.width = num(inp.width) || 0; out.height = num(inp.height) || 0; }
      else if (/CheckpointLoader/.test(c) && !out.model) out.model = String(inp.ckpt_name || '');
      else if (/^(UNETLoader|UnetLoaderGGUF|DiffusionModelLoader)/.test(c) && !out.model) out.model = String(inp.unet_name || inp.model_name || '');
      else if (/^LoraLoader/.test(c) && typeof inp.lora_name === 'string') out.loras.push({ name: inp.lora_name, multiplier: num(inp.strength_model) !== null ? num(inp.strength_model) : 1 });
      else if (c === 'CLIPSetLastLayer' && inp.stop_at_clip_layer < 0) out.clip = -inp.stop_at_clip_layer;
    }
    return out.prompt || out.steps ? out : null;
  }

  // What made an image from its texts: A1111's text first, then a JSON (tensor.art, Civitai), then ComfyUI.
  function impSettings(texts, other) {
    function json(s) { try { var o = JSON.parse(s); return o && typeof o === 'object' ? o : null; } catch (e) { return null; } }
    var t = texts.parameters || texts.Parameters || '';
    if (t && t.charAt(0) !== '{') return { s: impFromA1111(t), text: t };
    var gd = json(texts.generation_data || texts.generationData || '') || (t ? json(t) : null);
    if (gd && !gd.class_type) return { s: impFromJson(gd) };
    var cg = json(texts.prompt || '');
    if (cg && typeof cg === 'object') { var c = impFromComfy(cg); if (c) return { s: c }; }
    if (other) {
      var oj = json(other);
      if (oj) {
        if (oj.prompt && typeof oj.prompt === 'object') { var c2 = impFromComfy(oj.prompt); if (c2) return { s: c2 }; }
        return { s: impFromJson(oj) };
      }
      return { s: impFromA1111(other), text: other };
    }
    if (texts.Description || texts.Comment) return { s: impFromA1111(texts.Description || texts.Comment), text: texts.Description || texts.Comment };
    return null;
  }

  // A1111's text for settings read from a JSON or ComfyUI, with sd.cpp's JSON at the end.
  function impParameters(found, w, h) {
    var s = found.s, sm = impSampler(s.sampler, s.scheduler);
    var j = {
      prompt: { positive: s.prompt || '', negative: s.negative || '' },
      width: s.width || w, height: s.height || h,
      seed: s.seed !== null && !isNaN(s.seed) ? s.seed : -1,
      clip_skip: s.clip || 0,
      sampling: { steps: s.steps || 0, method: sm.method, scheduler: sm.scheduler, guidance: { txt_cfg: s.cfg !== null && !isNaN(s.cfg) ? s.cfg : 0 } },
      models: s.model ? { model: s.model } : {},
      loras: s.loras || [],
      ps5sd: { build: 'imported' }
    };
    var text = found.text;
    if (!text) {
      var bits = [];
      if (s.steps) bits.push('Steps: ' + s.steps);
      if (s.sampler) bits.push('Sampler: ' + s.sampler);
      if (s.scheduler) bits.push('Schedule type: ' + s.scheduler);
      if (s.cfg !== null && !isNaN(s.cfg)) bits.push('CFG scale: ' + s.cfg);
      if (j.seed >= 0) bits.push('Seed: ' + j.seed);
      bits.push('Size: ' + j.width + 'x' + j.height);
      if (s.model) bits.push('Model: ' + s.model);
      if (s.clip) bits.push('Clip skip: ' + s.clip);
      text = (s.prompt || '') + (s.negative ? '\nNegative prompt: ' + s.negative : '') + '\n' + bits.join(', ');
    }
    if (!/\nSteps: |^Steps: /.test(text)) text = text.replace(/\s+$/, '') + '\nSteps: ' + (s.steps || 0);
    return String(text).replace(/,\s*SDCPP:\s*\{[\s\S]*$/, '').replace(/\s+$/, '') + ', SDCPP: ' + JSON.stringify(j);
  }

  function impBase64(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 32768)));
    return btoa(s);
  }

  function impJoin(parts) {
    var n = 0, i;
    for (i = 0; i < parts.length; i++) n += parts[i].length;
    var out = new Uint8Array(n), at = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], at); at += parts[i].length; }
    return out;
  }

  // One file into {image: <base64 PNG>, parameters, read: true when settings were found}, or an error.
  function impPrepare(file, cb) {
    var fr = new FileReader();
    fr.onerror = function () { cb('could not be read'); };
    fr.onload = function () {
      var u8 = new Uint8Array(fr.result);
      if (impIsPng(u8)) {
        impPngTexts(u8, function (texts, keep, w, h) {
          var found = impSettings(texts, '');
          cb(null, { image: impBase64(impJoin(keep)), parameters: found ? impParameters(found, w, h) : '', read: !!found });
        });
        return;
      }
      var other = impOtherText(u8);
      var url = URL.createObjectURL(file), img = new Image();
      img.onerror = function () { URL.revokeObjectURL(url); cb('is not an image the browser can open'); };
      img.onload = function () {
        var c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        var found = impSettings({}, other);
        cb(null, { image: c.toDataURL('image/png'), parameters: found ? impParameters(found, c.width, c.height) : '', read: !!found });
      };
      img.src = url;
    };
    fr.readAsArrayBuffer(file);
  }

  // The picked files, one after the other.
  function importImages(files) {
    if (impBusy || !files || !files.length) return;
    impBusy = true;
    var list = [], i, saved = 0, plain = [], bad = [];
    for (i = 0; i < files.length; i++) list.push(files[i]);
    $('gimport').disabled = true;
    function next() {
      if (!list.length) {
        impBusy = false;
        $('gimport').disabled = false;
        refreshGallery();
        toast((saved ? saved + (saved === 1 ? ' image is' : ' images are') + ' in the gallery.' : 'Nothing was added.') +
          (plain.length ? ' No prompt or settings found in: ' + plain.join(', ') + '.' : '') +
          (bad.length ? ' Left out: ' + bad.join('; ') + '.' : ''), plain.length || bad.length ? 9000 : 4000);
        return;
      }
      var f = list.shift();
      toast('Adding ' + f.name + '…', 60000);
      if (!/^image\/(png|jpeg|webp)$/i.test(f.type) && !/\.(png|jpe?g|webp)$/i.test(f.name)) { bad.push(f.name + ' is not a PNG, JPEG or WebP'); next(); return; }
      impPrepare(f, function (err, d) {
        if (err) { bad.push(f.name + ' ' + err); next(); return; }
        req('POST', APP + '/gallery', { image: d.image, parameters: d.parameters }, function (code, data) {
          if (code === 201 && data && data.saved) { saved++; if (!d.read) plain.push(f.name); }
          else bad.push(f.name + ': ' + ((data && data.error) || 'the server said ' + code));
          next();
        }, 120000);
      });
    }
    next();
  }
