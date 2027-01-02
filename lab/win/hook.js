(() => {
  const b = (n) => process.getBuiltinModule(n), fs = b('node:fs'), fsp = b('node:fs/promises'), cp = b('node:child_process'), crypto = b('node:crypto'), { Readable } = b('node:stream')
  const L = (globalThis.__lab = { marks: [], reads: [] }), memo = MEMO, mode = MODE, now = () => performance.timeOrigin + performance.now()
  const mark = (n, x) => L.marks.push([now(), n, x]), ours = (p) => /daemon-host-profiles|[\\/]resources[\\/]/i.test(String(p))
  const sig = (p) => { const s = fs.statSync(p, { bigint: true }); return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') }
  // Trial arms: bigger pieces, hashing on another thread, both files at once, and both started as soon as Electron is ready.
  const jobs = new Map(), isBun = (p) => /orca-runtime.*\.(exe|tmp)$/i.test(p)
  const offThread = (p) => {
    const key = p.toLowerCase(), old = jobs.get(key)
    if (old && old.sig === sig(p)) return old
    const job = { sig: sig(p), at: now() }
    job.sha = new Promise((ok, no) => {
      const w = new (b('node:worker_threads').Worker)(`const{workerData:p,parentPort}=require('worker_threads'),fs=require('fs'),h=require('crypto').createHash('sha256'),f=fs.openSync(p),x=Buffer.allocUnsafe(4194304);let n;while((n=fs.readSync(f,x,0,x.length,null)))h.update(x.subarray(0,n));fs.closeSync(f);parentPort.postMessage(h.digest('hex'))`, { eval: true, workerData: p })
      w.once('message', (v) => { job.end = now(); ok(v) }); w.once('error', no)
    })
    job.sha.catch(() => {}); jobs.set(key, job)
    return job
  }
  const copies = () => { try { const e = b('node:module').createRequire(process.resourcesPath + '/x.js')('electron'), d = process.env.LOCALAPPDATA + '\\Orca\\daemon-host-profiles\\' + crypto.createHash('sha256').update(b('node:path').win32.resolve(e.app.getPath('userData')).toLowerCase()).digest('hex').slice(0, 16) + '\\' + e.app.getVersion() + '\\bun-aot'; return fs.readdirSync(d).filter((f) => f.endsWith('.exe')).map((f) => d + '\\' + f) } catch (e) { L.copiesError = e.message; return [] } }
  const both = () => { for (const p of [process.resourcesPath + '\\runtime\\bun-aot\\orca-runtime.exe', ...copies()]) offThread(p) }
  if (mode === 'early') { const t = setInterval(() => { try { if (!process.mainModule) return; const { app } = process.mainModule.require('electron'); clearInterval(t); app.whenReady().then(() => { L.early = now(); both() }) } catch (e) { L.earlyError = e.message } }, 20) }
  // When the window exists, has loaded and has drawn; asked of every arm, so a check that slows the app shows up here.
  { const t = setInterval(() => { try { if (!process.mainModule) return; const { app } = process.mainModule.require('electron'); clearInterval(t)
    app.whenReady().then(() => mark('electronReady'))
    app.on('browser-window-created', (_, w) => { mark('window'); w.webContents.once('dom-ready', () => mark('dom')); w.webContents.once('did-finish-load', () => mark('loaded')); w.once('ready-to-show', () => mark('shown')) })
  } catch (e) { L.windowError = e.message } }, 20) }
  // The fix's own limit for waiting on the copy's check: none ('nowait') or as long as it takes ('wait').
  { const tp = b('node:timers/promises'), f = tp.setTimeout; tp.setTimeout = (ms, v, ...r) => { if (v !== 'late') return f(ms, v, ...r); L.late = now(); return f(mode === 'nowait' ? 0 : mode === 'wait' ? 120000 : ms, v, ...r) } }
  // The fix's own check of both files, on its threads: when it ran; left out ('skip'), or one file after the other ('seq').
  { const wt = b('node:worker_threads'), W = wt.Worker
    wt.Worker = class extends W { constructor(src, o) {
      const check = o?.name === 'orca-runtime-copy' && !o.workerData?.target, n = L.checks = (L.checks ?? 0) + (check ? 1 : 0)
      if (!check) return super(src, o), this
      const skip = mode === 'skip' && typeof memo === 'string'
      if (mode === 'seq') { const gate = new SharedArrayBuffer(4), prev = globalThis.__gate; globalThis.__gate = gate; super(`{const g=require('node:worker_threads').workerData;if(g.prev)Atomics.wait(new Int32Array(g.prev),0,0,60000)}` + src + `\n{const g=new Int32Array(require('node:worker_threads').workerData.gate);Atomics.store(g,0,1);Atomics.notify(g,0)}`, { ...o, workerData: { ...o.workerData, gate, prev } }) }
      else super(skip ? `require('node:worker_threads').parentPort.postMessage(${JSON.stringify(memo)})` : src, o)
      mark('check' + n); this.once('message', () => mark('checked' + n))
    } } }
  const read = fs.createReadStream
  fs.createReadStream = function (p, ...a) {
    if (!ours(p) || a[0]?.start) return read.call(this, p, ...a)
    const r = { p: String(p), at: now() }
    L.reads.push(r)
    const known = memo?.[r.p]
    if (known && known.sig === sig(r.p)) { const t = Buffer.from('x'); t.__sha = known.sha; r.end = now(); r.memo = 1; return Readable.from([t]) }
    const big = isBun(r.p), elu = performance.eventLoopUtilization(), cpu = process.cpuUsage()
    const busy = () => { const e = performance.eventLoopUtilization(elu), c = process.cpuUsage(cpu); r.busy = Math.round(e.utilization * 100); r.cpu = Math.round((c.user + c.system) / 1000); r.end = now() }
    if (big && /worker|par|early/.test(mode)) {
      if (mode !== 'worker') both()
      const job = offThread(r.p)
      return Readable.from((async function* () { const t = Buffer.from('x'); t.__sha = await job.sha; r.thread = Math.round(job.end - job.at); busy(); yield t })())
    }
    if (big && mode === 'big') a = [{ highWaterMark: 4 << 20 }]
    const s = read.call(this, p, ...a)
    if (big) { r.n = 0; s.on('data', () => r.n++); s.on('end', busy) }
    s.on('end', () => (r.end = now())); s.on('open', () => { try { r.size = fs.statSync(r.p).size } catch {} })
    return s
  }
  const hash = crypto.createHash
  crypto.createHash = function (...a) {
    const h = hash.apply(this, a), u = h.update, d = h.digest
    let sha
    h.update = function (x, ...r) { if (x?.__sha) { sha = x.__sha; return h } return u.call(h, x, ...r) }
    h.digest = function (e) { return sha ?? d.call(h, e) }
    return h
  }
  for (const [o, how] of [[fsp, 'copyFile'], [fsp, 'cp'], [fsp, 'rename']]) {
    const f = o[how]
    o[how] = async function (x, y, ...r) { if (!ours(x) && !ours(y)) return f.call(o, x, y, ...r); const at = now(); try { return await f.call(o, x, y, ...r) } finally { L.reads.push({ how, p: String(y), at, end: now() }) } }
  }
  for (const how of ['spawn', 'fork']) {
    const f = cp[how]
    cp[how] = function (x, y, ...r) {
      const line = `${x} ${Array.isArray(y) ? y.join(' ') : ''}`, daemon = /daemon-entry/.test(line) && !/relay-entry/.test(line)
      if (daemon) mark('spawn', line.slice(0, 200))
      const c = f.call(this, x, y, ...r)
      if (daemon) { mark('spawned'); c.on('message', (m) => m?.type === 'ready' && mark('ready')); c.on('exit', (e) => mark('exit', e)) }
      return c
    }
  }
  b('node:module').syncBuiltinESMExports()
  return 'hooked'
})()
