'use strict'
// QA safety guard. Must be the FIRST preload. The app may reach only qamove1* distros; anything unclear is refused.
// Fails closed: no policy, no drive list or no writable log = this process ends.
if (!globalThis[Symbol.for('qa.guard')]) {
  const fatal = (why) => { try { process.stderr.write(`QA guard: ${why}\n`) } catch {} for (;;) { try { process.kill(process.pid, 'SIGKILL') } catch {} process.exit(97) } }
  let S
  try {
    const G = (n) => process.getBuiltinModule('node:' + n)
    const crypto = G('crypto'), fs = G('fs'), cp = G('child_process'), Module = G('module'), wt = G('worker_threads'), path = G('path'), net = G('net'), dgram = G('dgram')
    const P = require(path.join(__dirname, 'guard-policy.cjs'))
    const drives = P.parseDrives(process.env.QA_GUARD_DRIVES); if (!drives) fatal('QA_GUARD_DRIVES missing')
    const LOG = process.env.QA_GUARD_LOG; if (!LOG) fatal('QA_GUARD_LOG missing')
    const append = fs.appendFileSync.bind(fs), read0 = fs.readFileSync.bind(fs), stat0 = fs.statSync.bind(fs); const SELF = __filename
    const who = `${process.type || 'node'}${wt.isMainThread ? '' : ':worker'}`
    const note = (k, why, what) => { try { append(LOG, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ppid: process.ppid, who, k, why, what: what === undefined ? undefined : String(what).slice(0, 300) }) + '\n') } catch (e) { fatal('log not writable: ' + e.code) } }
    const err = (why) => Object.assign(new Error(`ENOENT: refused by QA guard (${why})`), { code: 'ENOENT', errno: -4058, syscall: 'qa-guard' })
    const refuse = (kind, why, what) => { note('refused', `${kind}: ${why}`, what); return err(why) }
    S = { P, drives, note, refused: 0 }
    note('guarded', `argv ${process.argv.slice(0, 2).map((x) => path.basename(String(x))).join(' ')}`)

    // Children that run Node must load the guard too, whatever environment the app gives them.
    const WIN = process.platform === 'win32', trusted = new Map(); const sum = (f) => { const st = stat0(f); const key = `${f}|${st.size}|${st.mtimeMs}`; if (!trusted.has(key)) trusted.set(key, `${st.size} ${crypto.createHash('sha256').update(read0(f)).digest('hex')}`); return trusted.get(key) }
    // By content, not by name: a Bun file called node.exe is not Node. Orca copies Electron into the profile for its daemon.
    const isNode = (f) => { try { if (path.resolve(String(f)) === process.execPath) return !process.versions.bun; if (!/\.exe$/i.test(String(f)) && WIN) return false; const size = stat0(f).size; return [process.execPath, ...(WIN ? [P.ELECTRON, 'C:\\Program Files\\nodejs\\node.exe'] : [])].some((x) => { try { return stat0(x).size === size && sum(x) === sum(f) } catch { return false } }) } catch { return false } }
    // The file Windows would start for a bare name: the start folder first, then PATH.
    const resolver = (pairs, cwd) => (name) => { const hit = (pairs || []).map(String).find((x) => /^path=/i.test(x)); const dirs = [cwd || process.cwd(), ...(hit ? hit.slice(5) : process.env.PATH || '').split(';').filter(Boolean)]; for (const d of dirs) for (const e of /\.[a-z]+$/i.test(name) ? [''] : ['.com', '.exe']) { const f = path.join(d.replace(/^"|"$/g, ''), name + e); try { if (stat0(f).isFile()) return f } catch {} } return null }
    const how = (pairs, cwd) => (WIN ? { resolve: resolver(pairs, cwd), isNode } : { isNode })
    const quoted = SELF.replace(/\\/g, '/'); const mine = `--require=${quoted}`
    const withGuard = (value) => { const rest = String(value || '').split(/\s+/).filter((x) => x && x !== mine).join(' '); return rest ? `${mine} ${rest}` : mine }
    const guardEnv = (env) => { const e = { ...env }; for (const k of Object.keys(e)) if (/^NODE_OPTIONS$/i.test(k) && k !== 'NODE_OPTIONS') { e.NODE_OPTIONS = e[k]; delete e[k] } e.NODE_OPTIONS = withGuard(e.NODE_OPTIONS); e.QA_GUARD_DRIVES = process.env.QA_GUARD_DRIVES; e.QA_GUARD_LOG = LOG; return e }
    const guardPairs = (pairs) => { const e = {}; for (const x of pairs || []) { const i = x.indexOf('=', 1); e[x.slice(0, i)] = x.slice(i + 1) } return Object.entries(guardEnv(e)).map(([k, v]) => `${k}=${v}`) }
    const gate = (kind, file, args, cwd, pairs) => { const h = how(pairs, cwd), why = P.checkSpawn(file, args, cwd, drives, h); if (why) throw refuse(kind, why, [file, ...(args || [])].join(' ')); const k = P.programKind(file, h); if (k !== 'node') note('child-unguarded', P.base(file), [file, ...(args || [])].join(' ')); return k }

    const own = new Set([process.pid]); const spawn0 = cp.ChildProcess.prototype.spawn
    cp.ChildProcess.prototype.spawn = function (o) { const k = gate('spawn', o.file, (o.args || []).slice(1), o.cwd, o.envPairs); if (k === 'node') { o.envPairs = guardPairs(o.envPairs); if (o.env) o.env = guardEnv(o.env) } const r = spawn0.apply(this, arguments); if (this.pid) own.add(this.pid), note('started', P.base(o.file), this.pid); return r }
    const bind = process.binding('spawn_sync'); const sync0 = bind.spawn
    bind.spawn = function (o) { const k = gate('spawnSync', o.file, (o.args || []).slice(1), o.cwd, o.envPairs); if (k === 'node') o.envPairs = guardPairs(o.envPairs); return sync0.apply(this, arguments) }
    if (process.binding('spawn_sync').spawn === sync0) fatal('spawnSync not covered')
    const binding0 = process.binding; process.binding = function (n) { if (/^(fs|process_wrap|spawn_sync|pipe_wrap|tcp_wrap)$/.test(n)) throw refuse('process.binding', 'raw binding', n); return binding0.apply(this, arguments) }
    // Only processes of this run may be ended or signalled; signal 0 only asks.
    const ours = (pid) => own.has(Math.abs(pid)) || new RegExp(`"pid":${Math.abs(pid)},|"k":"started"[^\\n]*"what":"${Math.abs(pid)}"`).test(read0(LOG, 'utf8'))
    const kill0 = process.kill; process.kill = function (pid, sig) { if (sig !== 0 && !ours(Number(pid))) throw Object.assign(refuse('kill', 'a process that is not of this run', pid), { code: 'EPERM' }); return kill0.apply(this, arguments) }
    // Pipes and local ports: only what a process of this run listens on (written to the log once Windows has given it the name), or a name with the pid of one.
    const listening = (what) => read0(LOG, 'utf8').includes(`"k":"listening","why":${JSON.stringify(what)}`)
    const pipeWhy = (name) => { const pid = P.pipePid(name); return listening('pipe ' + name) || (pid && ours(pid)) ? null : 'a pipe that is not of this run' }
    const LOCAL = /^(localhost\.?|.*\.localhost|127\..*|0\.0\.0\.0|0|\[?(::1?|::ffff:(127\.|7f).*)\]?)$/i
    const connect0 = net.Socket.prototype.connect
    net.Socket.prototype.connect = function (...a) { let o = Array.isArray(a[0]) ? a[0][0] : a[0]; if (o === null || typeof o !== 'object') o = typeof o === 'string' && !/^\d+$/.test(o) ? { path: o } : { port: o, host: typeof a[1] === 'string' ? a[1] : undefined }
      let why = null, what; if (o.path) { what = String(o.path); const n = P.pipeName(what); why = n === null ? P.checkPath(what, drives) || (WIN ? 'not a pipe path' : null) : pipeWhy(n) } else if (o.port !== undefined && LOCAL.test(o.host || 'localhost')) { what = `${o.host || 'localhost'}:${o.port}`; why = listening('port ' + Number(o.port)) ? null : 'a local port that is not of this run' }
      if (!why) return connect0.apply(this, a); const e = Object.assign(refuse('connect', why, what), { code: o.path ? 'ENOENT' : 'ECONNREFUSED' }); this.connecting = true; process.nextTick(() => { this.connecting = false; this.destroy(e) }); return this }
    // Listening: loopback or a pipe only. Anything else could bring up a Windows firewall question on the owner's desktop.
    const loopback = (h) => /^(localhost|127(\.\d{1,3}){3}|::1)$/i.test(String(h ?? '')), LATER = { code: 'EADDRNOTAVAIL', syscall: 'listen' }
    const listenWhy = (a) => { let o = Array.isArray(a[0]) ? a[0][0] : a[0]; if (o === null || typeof o !== 'object') o = typeof o === 'string' && !/^\d+$/.test(o) ? { path: o } : { port: o, host: typeof a[1] === 'string' ? a[1] : undefined }
      if (typeof o.path === 'string' && o.port === undefined) { const n = P.pipeName(o.path), why = P.checkPath(o.path, drives) || (WIN && n === null ? 'not a pipe path' : null); return why ? [why, o.path] : null } if (o.fd !== undefined || o._handle || o.handle || typeof o.fd === 'number') return ['a handle of unknown address', 'handle']; return loopback(o.host) ? null : ['not a loopback address', `${o.host || '(every address)'}:${o.port ?? 0}`] }
    const listen0 = net.Server.prototype.listen
    net.Server.prototype.listen = function (...a) { const no = listenWhy(a); if (no) { const e = Object.assign(refuse('listen', ...no), LATER); process.nextTick(() => this.emit('error', e)); return this } this.prependOnceListener('listening', () => { const at = this.address(); if (typeof at === 'string') note('listening', 'pipe ' + (P.pipeName(at) ?? at)); else if (at) note('listening', 'port ' + at.port, at.address) }); return listen0.apply(this, a) }
    const bind0 = dgram.Socket.prototype.bind // also what send() does by itself on a socket that isn't bound yet
    dgram.Socket.prototype.bind = function (...a) { const o = a[0] && typeof a[0] === 'object' ? a[0] : { port: a[0], address: typeof a[1] === 'string' ? a[1] : undefined }; if (loopback(o.address) && o.fd === undefined) return bind0.apply(this, a); const e = Object.assign(refuse('udp', 'not a loopback address', `${o.address || '(every address)'}:${o.port ?? 0}`), LATER); process.nextTick(() => this.emit('error', e)); return this }
    const chdir0 = process.chdir; if (wt.isMainThread) process.chdir = function (d) { const why = P.checkPath(d, drives); if (why) throw refuse('chdir', why, d); return chdir0.apply(this, arguments) }

    const TWO = /^(rename|copyFile|cp|symlink|link)(Sync)?$/
    const badFs = (n, a) => { const list = [a[0]]; if (TWO.test(n)) list.push(a[1]); if (/^glob/.test(n) && a[1]) { list.push(a[1].cwd); if (Array.isArray(a[0])) list.push(...a[0]) } for (const x of list) { const v = Array.isArray(x) ? null : x; if (typeof v === 'string' || Buffer.isBuffer(v) || v instanceof Uint8Array || (v && typeof v.href === 'string')) { const why = P.checkPath(v, drives, process.cwd()) || (P.pipeName(v) ? pipeWhy(P.pipeName(v)) : null); if (why) return [why, v] } } return null }
    const wrapFs = (o, promise) => { for (const n of Object.keys(o)) { const f = o[n]; if (typeof f !== 'function' || /^[A-Z_]/.test(n)) continue
      const make = (real) => function (...a) { const bad = badFs(n, a); if (!bad) return real.apply(this, a); const e = refuse('fs.' + n, bad[0], bad[1]); if (promise && !/^(watch|glob)$/.test(n)) return Promise.reject(e); if (n === 'existsSync') return false; const cb = a[a.length - 1]; if (!promise && typeof cb === 'function' && !/Sync$|^watch/.test(n)) { process.nextTick(n === 'exists' ? () => cb(false) : () => cb(e)); return undefined } throw e }
      const g = make(f); for (const k of Reflect.ownKeys(f)) { if (k === 'length' || k === 'name' || k === 'prototype') continue; try { g[k] = typeof f[k] === 'function' && k === 'native' ? make(f[k]) : f[k] } catch {} }
      Object.defineProperty(g, 'name', { value: f.name, configurable: true })
      o[n] = g; if (o[n] !== g) fatal(`fs.${n} not covered`) } }
    wrapFs(fs, false); wrapFs(fs.promises, true)
    // Electron's second fs, without its asar layer.
    const coverOriginalFs = (o) => { if (o && o !== fs && !S.originalFs) { S.originalFs = true; const p = o.promises; wrapFs(o, false); if (p && p !== fs.promises) wrapFs(p, true) } return o }

    // Workers keep the guard even when the app gives them their own env or execArgv.
    const Worker0 = wt.Worker
    wt.Worker = class Worker extends Worker0 { constructor(file, o = {}) { const why = o.eval ? null : P.checkPath(file, drives); if (why) throw refuse('worker', why, file); const n = { ...o }; if (n.env && n.env !== wt.SHARE_ENV) n.env = guardEnv(n.env); if (n.execArgv) n.execArgv = ['--require', SELF, ...n.execArgv]; super(file, n) } }

    // Native add-ons: every string or small buffer given to one (also in arrays, objects and constructors) is checked first.
    const deep = (v, d = 0, out = []) => { if (typeof v === 'string' || (ArrayBuffer.isView(v) && v.byteLength <= 4096)) out.push(v); else if (v && typeof v === 'object' && d < 4) { if (typeof v.href === 'string') out.push(v.href); else for (const k of Object.keys(v).slice(0, 500)) deep(v[k], d + 1, out) } return out }
    const nativeGate = (label, args) => { const name = label.split('.').pop(), start = P.nativeStart(name, args, drives, how(null, null))
      if (/terminate|kill/i.test(name)) for (const n of args) if (typeof n === 'number' && n > 4 && !ours(n)) throw refuse(`native ${label}`, 'a process that is not of this run', n)
      if (start) { if (start.why) throw refuse(`native ${label}`, start.why, deep(args.slice(0, 3)).join(' ')); if (start.kind !== 'node') note('child-unguarded', 'native ' + label, deep(args.slice(0, 3)).join(' ')); else if (start.env !== null) { const e = args[start.env]; args[start.env] = Array.isArray(e) ? guardPairs(e) : guardPairs(String(e || '').split('\0').filter(Boolean)).sort((a, b) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1)).join('\0') + (/\0$/.test(String(e || '')) ? /\0*$/.exec(String(e))[0] : '') }; return }
      for (const s of deep(args.filter((x, i) => !P.isPermissionText(name, i, x)))) { const why = P.checkNativeString(s, drives) || (P.pipeName(s) ? pipeWhy(P.pipeName(s)) : null); if (why) throw refuse(`native ${label}`, why, s) } }
    const proxies = new WeakMap()
    const cover = (value, label, self) => { if (typeof value !== 'function') return value; if (proxies.has(value)) return proxies.get(value)
      const p = new Proxy(value, { apply: (t, me, a) => { nativeGate(label, a); return Reflect.apply(t, me === self.proxy ? self.raw : me, a) }, construct: (t, a, nt) => { nativeGate('new ' + label, a); return Reflect.construct(t, a, nt === p ? t : nt) } }); proxies.set(value, p); return p }
    const coverModule = (raw, label) => { if (typeof raw === 'function') return cover(raw, label, { raw, proxy: null }); if (!raw || typeof raw !== 'object') return raw; const self = { raw }
      self.proxy = new Proxy({}, { get: (_, k) => cover(raw[k], `${label}.${String(k)}`, self), set: (_, k, v) => { raw[k] = v; return true }, has: (_, k) => k in raw, ownKeys: () => Reflect.ownKeys(raw), getOwnPropertyDescriptor: (_, k) => (k in raw ? { configurable: true, enumerable: true, writable: true, value: cover(raw[k], `${label}.${String(k)}`, self) } : undefined) }); return self.proxy }
    const dl0 = process.dlopen; process.dlopen = function (m, file) { const why = P.checkPath(file, drives); if (why) throw refuse('dlopen', why, file); const r = dl0.apply(this, arguments); m.exports = coverModule(m.exports, path.basename(String(file))); note('native', path.basename(String(file))); return r }
    S.coverModule = coverModule

    // node:sqlite opens files itself.
    const coverSqlite = (m) => { if (!m || !m.DatabaseSync || m.DatabaseSync.__qa) return m; const D0 = m.DatabaseSync; const sql = (q) => { if (/\battach\b|\bvacuum\b[\s\S]*\binto\b|load_extension/i.test(String(q))) { const why = P.checkText(q, drives); if (why) throw refuse('sqlite', why, 'ATTACH/VACUUM') } }
      const D = class DatabaseSync extends D0 { constructor(file, ...r) { const why = P.checkPath(file, drives); if (why) throw refuse('sqlite', why, file); super(file, ...r) } exec(q) { sql(q); return super.exec(q) } prepare(q, ...r) { sql(q); return super.prepare(q, ...r) } }
      D.__qa = true; m.DatabaseSync = D; if (m.backup) { const b0 = m.backup; m.backup = function (db, file) { const why = P.checkPath(file, drives); if (why) throw refuse('sqlite', why, file); return b0.apply(this, arguments) } } if (m.DatabaseSync !== D) fatal('node:sqlite not covered'); return m }
    try { const w0 = process.emitWarning; process.emitWarning = () => {}; try { coverSqlite(process.getBuiltinModule('node:sqlite')) } finally { process.emitWarning = w0 } } catch (e) { if (!/DatabaseSync|No such/.test(String(e))) throw e }

    // Electron calls that open paths or start Node processes.
    const coverElectron = (el) => { if (!el || typeof el !== 'object' || S.electron) return el; S.electron = true
      const patch = (o, names, kind) => { if (!o) return; for (const n of names) { const f = o[n]; if (typeof f !== 'function') continue; o[n] = function (...a) { for (const s of deep(a)) { const why = P.checkPath(s, drives); if (why) throw refuse(`${kind}.${n}`, why, s) } return f.apply(this, a) }; } }
      // Calls that act on the owner's desktop, links, login items or browser, or start Orca outside this process tree.
      const never = (o, names, kind, result) => { if (!o) return; for (const n of names) { if (typeof o[n] !== 'function') continue; const f = function (...a) { const e = refuse(`${kind}.${n}`, "acts on the owner's session", deep(a).join(' ')); return result(n, e) }; try { o[n] = f } catch {} if (o[n] !== f) Object.defineProperty(o, n, { value: f, configurable: true }); if (o[n] !== f) fatal(`${kind}.${n} not covered`) } }
      never(el.shell, ['openPath', 'openExternal', 'showItemInFolder', 'trashItem', 'readShortcutLink', 'writeShortcutLink'], 'shell', (n, e) => { if (/^(openPath|openExternal|trashItem)$/.test(n)) return Promise.reject(e); if (n === 'showItemInFolder') return undefined; throw e })
      never(el.app, ['relaunch', 'setAsDefaultProtocolClient', 'removeAsDefaultProtocolClient', 'setLoginItemSettings', 'setJumpList', 'setUserTasks', 'addRecentDocument', 'clearRecentDocuments'], 'app', () => false); never(el.autoUpdater, ['quitAndInstall', 'checkForUpdates', 'setFeedURL'], 'autoUpdater', () => undefined)
      patch(el.net, ['fetch', 'request'], 'net'); patch(el.session, ['fromPath'], 'session'); patch(el.app, ['setPath'], 'app'); if (el.app && el.app.setPath) { const p0 = el.app.setPath; el.app.setPath = function (n, v) { const r = p0.apply(this, arguments); note('path', n, v); return r } }
      const u = el.utilityProcess; if (u && u.fork) { const f0 = u.fork; u.fork = function (file, a, o) { const list = Array.isArray(a) ? a : []; const opt = { ...(Array.isArray(a) ? o : a) }; const why = P.checkPath(file, drives) || P.checkPath(opt.cwd, drives); if (why) throw refuse('utilityProcess', why, file); opt.env = guardEnv(opt.env || process.env); return f0.call(this, file, list, opt) }; if (u.fork === f0) fatal('utilityProcess not covered') }
      return el }
    const coverBuiltin = (name, m) => (/^(node:)?original-fs$/.test(name) ? coverOriginalFs(m) : /^electron(\/(main|common))?$/.test(name) ? coverElectron(m) : m)
    // Electron puts its own _load on top later. Whatever is set becomes the inner one; what callers get always checks first and calls the one that was inner at that time.
    let inner = Module._load; const load0 = inner, outer = new WeakMap(), innerOf = new WeakMap()
    const checked = (f) => { if (!outer.has(f)) { const g = function (request) { const why = /^[\\/]|^[a-z]:|^file:/i.test(String(request)) ? P.checkPath(request, drives) : null; if (why) throw refuse('require', why, request); return coverBuiltin(String(request), f.apply(this, arguments)) }; outer.set(f, g); innerOf.set(g, f) } return outer.get(f) }
    Object.defineProperty(Module, '_load', { configurable: false, enumerable: true, get: () => checked(inner), set: (f) => { inner = innerOf.get(f) ?? f } })
    const builtin0 = process.getBuiltinModule; process.getBuiltinModule = function (n) { return coverBuiltin(String(n), builtin0.apply(this, arguments)) }
    Module.syncBuiltinESMExports()
    for (const [ok, what] of [[cp.ChildProcess.prototype.spawn !== spawn0, 'spawn'], [wt.Worker !== Worker0, 'Worker'], [net.Socket.prototype.connect !== connect0, 'connect'], [net.Server.prototype.listen !== listen0, 'listen'], [dgram.Socket.prototype.bind !== bind0, 'udp'], [process.dlopen !== dl0, 'dlopen'], [Module._load !== load0, '_load']]) if (!ok) fatal(what + ' not covered')
    globalThis[Symbol.for('qa.guard')] = S
  } catch (e) { fatal(e && e.stack) }
}
