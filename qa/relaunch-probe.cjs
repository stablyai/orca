// loaded through NODE_OPTIONS in every Orca main process, also a relaunched one: who it is, what it prints and why it ends
const fs = require('fs'), path = require('path')
if (process.versions.electron && process.type === 'browser' && process.env.QA_PROBE_DIR) {
  const file = path.join(process.env.QA_PROBE_DIR, `probe-${Date.now()}-${process.pid}.log`), t0 = Date.now()
  const put = (...a) => { try { fs.appendFileSync(file, `${new Date().toISOString().slice(11, 23)} +${Date.now() - t0} ${a.join(' ')}\n`) } catch {} }
  const at = () => new Error().stack.split('\n').slice(3, 9).map((x) => x.trim()).join(' < ')
  put('START pid', process.pid, 'ppid', process.ppid, 'cwd', process.cwd(), 'argv', JSON.stringify(process.argv)); put('ENV', JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(ORCA_|QA_|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_|ELECTRON_|CLAUDE_CONFIG|CODEX_HOME)/i.test(k)))))
  for (const s of ['stdout', 'stderr']) { try { const w = process[s].write.bind(process[s]); process[s].write = (d, ...r) => { put(s, String(d).trimEnd().slice(0, 600)); return w(d, ...r) } } catch (e) { put('no ' + s, e.message) } }
  for (const s of ['log', 'warn', 'error']) { const w = console[s].bind(console); console[s] = (...a) => { put('console.' + s, a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 900)); try { w(...a) } catch {} } }
  for (const k of ['exit', 'reallyExit', 'abort', 'kill']) { const f = process[k]?.bind(process); if (f) process[k] = (...a) => { put('process.' + k, a.join(), at()); return f(...a) } }
  process.on('exit', (c) => put('EXIT code', c)); process.on('uncaughtExceptionMonitor', (e, o) => put('UNCAUGHT', o, e?.stack))
  const M = require('module'), load = M._load; let hooked = false
  M._load = function (name) {
    const got = load.apply(this, arguments)
    if (name === 'electron' && got?.app && !hooked) {
      hooked = true
      try {
        const { app } = got
        for (const k of ['quit', 'exit', 'relaunch', 'requestSingleInstanceLock']) { const f = app[k].bind(app); app[k] = (...a) => { put('app.' + k + ' called', JSON.stringify(a), at()); const r = f(...a); put('app.' + k + ' returned', String(r)); return r } }
        for (const e of ['ready', 'before-quit', 'will-quit', 'quit', 'window-all-closed']) app.on(e, () => put('event ' + e))
      } catch (e) { put('HOOK FAILED', e.stack) }
    }
    return got
  }
}
