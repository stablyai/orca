// Preload loaded via -r before the app in main, workers, and utility processes. No product file is changed.
// - Lets real Windows Credential Manager reads/writes execute on the disposable runner.
// - Wraps native compareAndWriteGenericCredential so ONLY when <home>\fault-b exists AND the write
//   is account B's entry, it throws "CredWriteW failed with Win32 error 8" without writing.
// - Blocks non-loopback sockets, external credential/agent binaries, and hides user registry PATH.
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

  const identifyCred = (buf) => {
    if (!buf) return null
    try {
      const s = Buffer.from(buf).toString('utf8')
      if (s.includes('ben@example.test') || s.includes('sub-b') || s.includes('synthetic-b-')) return 'B'
      if (s.includes('ada@example.test') || s.includes('sub-a') || s.includes('synthetic-a-')) return 'A'
      const m = /"id_token"\s*:\s*"[^."]+\.([^."]+)\./.exec(s)
      if (m) {
        const claims = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
        if (claims.sub === 'sub-b' || claims.email === 'ben@example.test') return 'B'
        if (claims.sub === 'sub-a' || claims.email === 'ada@example.test') return 'A'
      }
      return 'other'
    } catch {
      return 'unparsed'
    }
  }

  const inspect = (m) => {
    if (m && typeof m === 'object') {
      if (typeof m.compareAndWriteGenericCredential === 'function' && !m.__qaCredWrapped) {
        Object.defineProperty(m, '__qaCredWrapped', { value: 1 })
        const origRead = m.readGenericCredential
        const origWrite = m.writeGenericCredential
        const origCas = m.compareAndWriteGenericCredential
        if (typeof origRead === 'function') {
          m.readGenericCredential = function (target) {
            const res = origRead.call(this, target)
            note({ credRead: true, target, acc: identifyCred(res) })
            return res
          }
        }
        if (typeof origWrite === 'function') {
          m.writeGenericCredential = function (target, user, data) {
            const acc = identifyCred(data)
            const res = origWrite.call(this, target, user, data)
            note({ credWrite: true, target, user, acc })
            return res
          }
        }
        m.compareAndWriteGenericCredential = function (target, user, data, expected) {
          const incoming = identifyCred(data)
          const expAcc = identifyCred(expected)
          const faultOn = Boolean(h && fs.existsSync(path.join(h, 'fault-b')))
          if (faultOn && incoming === 'B') {
            const stack = String(new Error().stack || '')
              .split('\n')
              .slice(1, 9)
              .map((l) => l.trim())
              .join(' | ')
            note({
              credCas: true,
              target,
              user,
              incoming,
              expected: expAcc,
              refused: true,
              win32Error: 8,
              stack
            })
            throw new Error('CredWriteW failed with Win32 error 8')
          }
          const res = origCas.call(this, target, user, data, expected)
          note({
            credCas: true,
            target,
            user,
            incoming,
            expected: expAcc,
            refused: false,
            wrote: res
          })
          return res
        }
        note({ credAddonWrapped: true })
      }
      if (typeof m.getKey === 'function' && !m.__qaReg && !m.HK) {
        Object.defineProperty(m, '__qaReg', { value: 1 })
        const o = m.getKey
        m.getKey = (root, p) =>
          root === 0x80000001 && /^environment$/i.test(p) ? (note({ registryUserPath: 'hidden' }), []) : o.call(this, root, p)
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
      o = typeof a[0] === 'number' || /^\d+$/.test(a[0]) ? { port: a[0], host: typeof a[1] === 'string' ? a[1] : undefined } : { path: a[0] }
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
  Module.syncBuiltinESMExports()

  const spawn = cp.ChildProcess.prototype.spawn
  cp.ChildProcess.prototype.spawn = function (x) {
    const f = String(x.file)
    const l = f.toLowerCase()
    const base = l.split(/[\\/]/).pop()
    const args = (x.args || []).join(' ')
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
        else if (!env[i].includes('agy-guard.cjs')) env[i] += ' ' + add
      }
    }
    const refuse = (why) => {
      note({ refused: why, file: base })
      x.file = 'C:\\refused-by-qa.exe'
    }
    const whole = (f + ' ' + args).toLowerCase()
    if (/^wsl(\.exe)?$/.test(base)) {
      refuse('wsl')
    } else if (/cmdkey|vaultcmd|credread/.test(whole)) {
      refuse('credential program')
    } else if (
      /(^|[\\/"' ])(claude|codex|gemini|grok|cursor-agent|copilot|opencode|droid|amp|auggie|gh|glab)(\.exe|\.cmd|\.bat|\.ps1)?(["' ]|$)/i.test(f) &&
      !l.startsWith(top) &&
      !l.startsWith(h.toLowerCase())
    ) {
      refuse('external agent')
    }
    globalThis.__qaSpawns.push({ at: Date.now(), file: base })
    return spawn.call(this, x)
  }

  if (main) {
    for (const k of ['warn', 'error']) {
      const o = console[k]
      console[k] = function (...a) {
        try {
          if (typeof a[0] === 'string' && a[0].includes('automatic account switch failed')) {
            const meta = a[1] && typeof a[1] === 'object' ? a[1] : {}
            const errObj = meta.error
            note({
              switchFailedWarn: true,
              suppressed: typeof meta.suppressed === 'number' ? meta.suppressed : 0,
              err: String(errObj?.message ?? errObj ?? '').slice(0, 200),
              cause: String(errObj?.cause?.message ?? errObj?.cause ?? '').slice(0, 200)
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
    try {
      const inspector = require('inspector')
      inspector.open(0, '127.0.0.1')
      const port = Number(new URL(inspector.url()).port)
      fs.writeFileSync(path.join(h, 'insp.tmp'), JSON.stringify({ pid: process.pid, port }))
      fs.renameSync(path.join(h, 'insp.tmp'), path.join(h, 'insp'))
    } catch (e) {
      note({ inspError: e.message })
    }
  }
  note({ guard: true })
}
