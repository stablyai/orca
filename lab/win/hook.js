(() => {
  const b = (n) => process.getBuiltinModule(n), fs = b('node:fs'), fsp = b('node:fs/promises'), cp = b('node:child_process'), crypto = b('node:crypto'), { Readable } = b('node:stream')
  const L = (globalThis.__lab = { marks: [], reads: [] }), memo = MEMO, now = () => performance.timeOrigin + performance.now()
  const mark = (n, x) => L.marks.push([now(), n, x]), ours = (p) => /daemon-host-profiles|[\\/]resources[\\/]/i.test(String(p))
  const sig = (p) => { const s = fs.statSync(p, { bigint: true }); return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') }
  const read = fs.createReadStream
  fs.createReadStream = function (p, ...a) {
    if (!ours(p) || a[0]?.start) return read.call(this, p, ...a)
    const r = { p: String(p), at: now() }
    L.reads.push(r)
    const known = memo?.[r.p]
    if (known && known.sig === sig(r.p)) { const t = Buffer.from('x'); t.__sha = known.sha; r.end = now(); r.memo = 1; return Readable.from([t]) }
    const s = read.call(this, p, ...a)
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
