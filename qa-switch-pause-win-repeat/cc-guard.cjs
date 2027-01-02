// Preload loaded via -r before the app in main, workers, and utility processes. No product file is changed.
// - answers every credential call with "nothing stored" and counts it
// - hides the user's own registry PATH
// - puts the stand-in folder first for every program start, and refuses external agent/credential programs
// - passively observes switch-failure logs and target file operations without changing product behavior
const path = require('path')
const fs = require('fs')
const cp = require('child_process')
const Module = require('module')
const wt = require('worker_threads')

if (!globalThis.__qaGuard) {
  const h = process.env.ORCA_E2E_QA_HOME || ''
  const top = (process.env.ORCA_E2E_QA_TOP || '').toLowerCase()
  const bin = process.env.ORCA_E2E_QA_BIN || path.join(h, 'bin')
  const self = __filename
  const electron = Boolean(process.versions.electron)
  const main = electron && process.type === 'browser'
  const kind = main ? 'main' : process.type || (wt.isMainThread ? 'child' : 'worker')
  const note = (x) => {
    try {
      fs.appendFileSync(path.join(h, 'guard.log'), JSON.stringify({ at: Date.now(), pid: process.pid, kind, ...x }) + '\n')
    } catch {}
  }
  globalThis.__qaGuard = { kind }
  globalThis.__qaSpawns = []
  const AG = /(^|[\\/"' ])(claude|codex|agy|antigravity|gemini|grok|cursor-agent|copilot|opencode|droid|amp|auggie|gh|glab)(\.exe|\.cmd|\.bat|\.ps1)?(["' ]|$)/i

  const inspect = (m) => {
    if (m && typeof m === 'object') {
      if (typeof m.readGenericCredential === 'function' && !m.__qa) {
        Object.defineProperty(m, '__qa', { value: 1 })
        m.readGenericCredential = () => {
          note({ credential: 'read', blocked: true })
          return null
        }
        for (const k of ['writeGenericCredential', 'compareAndWriteGenericCredential']) {
          m[k] = () => {
            note({ credential: k, blocked: true })
            throw new Error('refused by QA')
          }
        }
        note({ credentialGuard: m.readGenericCredential('probe-by-qa') === null })
      }
      if (typeof m.getKey === 'function' && !m.__qa && !m.HK) {
        Object.defineProperty(m, '__qa', { value: 1 })
        const o = m.getKey
        m.getKey = (root, p) =>
          root === 0x80000001 && /^environment$/i.test(p)
            ? (note({ registryUserPath: 'hidden' }), [])
            : o.call(m, root, p)
      }
    }
    return m
  }

  const load = Module._load
  Module._load = function (r, ...a) {
    const m = load.call(this, r, ...a)
    return typeof r === 'string' && r.endsWith('.node') ? inspect(m) : m
  }
  const ext = Module._extensions['.node']
  Module._extensions['.node'] = function (m, f) {
    ext(m, f)
    inspect(m.exports)
  }

  const net0 = require('net')
  const sc = net0.Socket.prototype.connect
  net0.Socket.prototype.connect = function (...a) {
    let o = Array.isArray(a[0]) ? a[0][0] : a[0]
    if (typeof o !== 'object' || !o) {
      o =
        typeof a[0] === 'number' || /^\d+$/.test(a[0])
          ? { port: a[0], host: typeof a[1] === 'string' ? a[1] : undefined }
          : { path: a[0] }
    }
    const host = o.path && !o.port ? null : String(o.host || 'localhost')
    if (host && !/^(127\.|localhost$|::1$|\[::1\]$|0\.0\.0\.0$|::ffff:127\.)/i.test(host)) {
      note({ blockedNet: host })
      process.nextTick(() => this.destroy(Object.assign(new Error('blocked by QA'), { code: 'ECONNREFUSED' })))
      return this
    }
    return sc.apply(this, a)
  }

  require('os').hostname = () => 'demo'
  const W = wt.Worker
  wt.Worker = class extends W {
    constructor(f, o = {}) {
      super(f, { ...o, execArgv: [...(o.execArgv || []), '-r', self] })
    }
  }

  // Passive read-only observation of switch-select and managed-home file operations (never alters return/error).
  if (main) {
    const markerRe = /codex-accounts[\\/]fake-acct-a[\\/]home[\\/]\.orca-managed-home(-linked)?$/i
    const origReadSync = fs.readFileSync
    fs.readFileSync = function (p, ...a) {
      if (typeof p === 'string' && /codex-accounts[\\/]fake-acct-b[\\/]home[\\/]auth\.json$/i.test(p)) {
        note({ codexSelectAuthRead: true })
      }
      try {
        return origReadSync.call(this, p, ...a)
      } catch (e) {
        if (e && (e.code === 'EBUSY' || e.code === 'EACCES' || e.code === 'EPERM') && typeof p === 'string' && markerRe.test(p)) {
          const st = String(e.stack || '') + '\n' + String(new Error().stack || '')
          note({ codexManagedHomeFail: /\.attribute\b/.test(st) ? 'codex-attr' : 'codex-switch', code: e.code, sync: true })
        }
        throw e
      }
    }
    const origWriteSync = fs.writeFileSync
    fs.writeFileSync = function (p, ...a) {
      if (typeof p === 'string' && /claude-profiles[\\/]selected-host\.\d+\..+\.tmp$/i.test(p)) {
        note({ claudePointerWriteTry: true })
      }
      return origWriteSync.call(this, p, ...a)
    }
    const origReadAsync = fs.promises.readFile
    fs.promises.readFile = async function (p, ...a) {
      try {
        return await origReadAsync.call(this, p, ...a)
      } catch (e) {
        if (e && (e.code === 'EBUSY' || e.code === 'EACCES' || e.code === 'EPERM') && typeof p === 'string' && markerRe.test(p)) {
          const st = String(e.stack || '') + '\n' + String(new Error().stack || '')
          note({ codexManagedHomeFail: /\.attribute\b/.test(st) ? 'codex-attr' : 'codex-switch', code: e.code })
        }
        throw e
      }
    }
  }
  Module.syncBuiltinESMExports()

  const spawn = cp.ChildProcess.prototype.spawn
  cp.ChildProcess.prototype.spawn = function (x) {
    const f = String(x.file)
    const l = f.toLowerCase()
    const base = l.split(/[\\/]/).pop()
    const args = (x.args || []).join(' ')
    let dec = ''
    const e = /-EncodedCommand"?\^?\s+"?\^?"?([A-Za-z0-9+/=]{80,})/i.exec(args)
    if (e) {
      dec = Buffer.from(e[1], 'base64')
        .toString('utf16le')
        .replace(/Read-OrcaValue '([A-Za-z0-9+/=]+)'/g, (_, b) => Buffer.from(b, 'base64').toString())
    }
    const rec = { at: Date.now(), file: base }
    const env = x.envPairs
    let pathSeen = false
    if (env) {
      for (let i = 0; i < env.length; i++) {
        if (/^path=/i.test(env[i])) {
          pathSeen = true
          const v = env[i].slice(5)
          if (!v.toLowerCase().startsWith(bin.toLowerCase() + ';')) env[i] = env[i].slice(0, 5) + bin + ';' + v
        }
      }
      if (!pathSeen) env.push('Path=' + bin)
      if (l === process.execPath.toLowerCase() && electron) {
        const i = env.findIndex((v) => /^node_options=/i.test(v))
        const add = '--require="' + self.replace(/\\/g, '/') + '"'
        if (i < 0) env.push('NODE_OPTIONS=' + add)
        else if (!env[i].includes('cc-guard.cjs')) env[i] += ' ' + add
      }
    }
    const refuse = (why) => {
      rec.refused = why
      note({ refused: why, file: base })
      x.file = 'C:\\refused-by-qa.exe'
    }
    const whole = (f + ' ' + args + ' ' + dec).toLowerCase()
    if (l.startsWith('c:\\users\\') && !l.startsWith(top)) refuse('user folder')
    else if (/^wsl(\.exe)?$/.test(base)) {
      const a = (x.args || []).slice(1).join(' ')
      rec.wsl = a.slice(0, 80)
      if (!process.env.ORCA_E2E_QA_WSL && !/^(-l|--list|--status|--version)/.test(a)) refuse('wsl')
    } else if (/cmdkey|vaultcmd|credread/.test(whole)) {
      note({ credential: 'program', blocked: true })
      refuse('credential program')
    } else {
      for (const m of whole.matchAll(
        /c:\\users\\[^"';|]*?\\(claude|codex|agy|antigravity|gemini|grok|gh|glab)(\.exe|\.cmd|\.ps1|\.bat)/g
      )) {
        if (!m[0].startsWith(top)) {
          refuse('real agent')
          break
        }
      }
    }
    if (AG.test(f) || AG.test(args)) rec.agent = true
    globalThis.__qaSpawns.push(rec)
    const r = spawn.call(this, x)
    rec.pid = this.pid
    return r
  }

  if (main) {
    for (const k of ['warn', 'error']) {
      const o = console[k]
      console[k] = function (...a) {
        try {
          if (typeof a[0] === 'string' && a[0].includes('automatic account switch failed')) {
            const meta = a[1] && typeof a[1] === 'object' ? a[1] : {}
            note({
              switchFailedWarn: true,
              suppressed: typeof meta.suppressed === 'number' ? meta.suppressed : 0,
              err: String(meta.error?.message ?? meta.error ?? '').slice(0, 180)
            })
          }
        } catch {}
        return o.apply(this, a)
      }
    }
    try {
      const u = require('electron').utilityProcess
      if (u && !u.__qa) {
        const o = u.fork.bind(u)
        u.fork = (f, a, opt = {}) =>
          o(path.join(__dirname, 'entry.cjs'), a, {
            ...opt,
            env: { ...(opt.env || process.env), ORCA_E2E_QA_ENTRY: f, ORCA_E2E_QA_GUARD: self }
          })
        u.__qa = true
      }
    } catch (e) {
      note({ utilityGuard: e.message })
    }
    const kill = process.kill.bind(process)
    const pp = process.ppid
    process.kill = (p, s) => {
      if (p === pp && s === 0) {
        try {
          return kill(p, s)
        } catch {
          note({ parentCheckAnswered: true })
          return true
        }
      }
      return kill(p, s)
    }
    try {
      const inspector = require('inspector')
      inspector.open(0, '127.0.0.1')
      const port = Number(new URL(inspector.url()).port)
      fs.writeFileSync(path.join(h, 'insp.tmp'), JSON.stringify({ pid: process.pid, port }))
      fs.renameSync(path.join(h, 'insp.tmp'), path.join(h, 'insp'))
    } catch (e) {
      note({ inspError: e.message })
    }
    globalThis.__qaRequire = require
  }
  note({ guard: true })
}
