// roles.mjs EXE OUT CORPUSDIR ROOT [ORDERDIR]: every orca-runtime helper together, doing real work over the app's own IPC.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
const [, , exe, out, corpus, ROOT, orders] = process.argv
const T = orders ? 180_000 : 60_000
const home = join(out, 'home')
mkdirSync(out, { recursive: true })
if (orders) mkdirSync(orders, { recursive: true })
cpSync(corpus, home, { recursive: true })
const ls = JSON.parse(readFileSync(join(home, 'corpus.json'), 'utf8'))
const role = {}
const win = process.platform === 'win32'
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => (win ? /^(path|systemroot|windir|comspec|temp|tmp|pathext|systemdrive)$/i : /^PATH$/).test(k)))
function start(name, entry, setup) {
  const t0 = performance.now()
  const child = spawn(exe, ['--orca-internal-child', entry], {
    cwd: out,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...base, HOME: home, USERPROFILE: home, APPDATA: join(home, 'a'), LOCALAPPDATA: join(home, 'l'), LANG: 'C.UTF-8', BUN_OPTIONS: '--smol', ORCA_USER_DATA: join(home, 'ud'),
      ORCA_USER_DATA_PATH: join(home, 'ud'), ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1',
      ...(orders ? { BUN_AOT_ORDER_OUT: join(orders, `${name}.order`) } : {})
    }
  })
  const r = (role[name] = { child, waits: [], err: '', ms: {} })
  child.stderr.on('data', (d) => (r.err += d))
  child.on('exit', (c, s) => { r.exit = c ?? s; for (const w of r.waits) w.no(new Error(`${name} exited ${c ?? s}: ${r.err.slice(-800)}`)) })
  r.until = (test, what) => new Promise((yes, no) => {
    const timer = setTimeout(() => no(new Error(`${name}: no ${what} in ${T} ms; ${r.err.slice(-800)}`)), T)
    r.waits.push({ test, yes: (v) => { clearTimeout(timer); yes(v) }, no: (e) => { clearTimeout(timer); no(e) } })
  })
  child.on('message', (m) => {
    r.last = m
    r.reply?.(m)
    for (const w of [...r.waits]) if (w.test(m)) { r.waits.splice(r.waits.indexOf(w), 1); w.yes(m) }
  })
  r.ready = r.until(setup.ready, 'ready').then((m) => { r.ms.ready = performance.now() - t0; return m })
  setup.first?.(child)
  return r
}
const childReady = (m) => m?.__orcaBackendIpc === 'child' && m.data?.type === 'ready'
const post = (r, portId, data) => r.child.send({ __orcaBackendIpc: 'port-msg', portId, data })
function memory(r) {
  const o = { rss: 0, pss: 0, own: 0, code: 0, codePss: 0 }
  let file = false
  for (const l of readFileSync(`/proc/${r.child.pid}/smaps`, 'utf8').split('\n')) {
    const h = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/.exec(l)
    if (h) { file = h[1] === exe; continue }
    const v = /^(\w+):\s+(\d+) kB/.exec(l)
    if (!v) continue
    const n = Number(v[2]) / 1024
    if (v[1] === 'Rss') { o.rss += n; if (file) o.code += n }
    if (v[1] === 'Pss') { o.pss += n; if (file) o.codePss += n }
    if (/^Private_(Clean|Dirty)$/.test(v[1]) && !(file && v[1] === 'Private_Clean')) o.own += n
  }
  return o
}
const cached = () => win || process.platform === 'darwin' ? null : JSON.parse(execFileSync('python3', ['-I', join(import.meta.dirname, 'cached.py'), exe]).toString())
function winSnap() {
  const ids = Object.values(role).map((r) => r.child.pid).join(',')
  const text = execFileSync('powershell', ['-NoProfile', '-Command', `$i=@(${ids}); Get-CimInstance Win32_PerfRawData_PerfProc_Process | ? { $i -contains $_.IDProcess } | select IDProcess,WorkingSet,WorkingSetPrivate,PrivateBytes | ConvertTo-Json`]).toString()
  const rows = JSON.parse(text)
  return Object.fromEntries(Object.entries(role).map(([k, r]) => { const x = rows.find((y) => y.IDProcess === r.child.pid); return [k, { rss: x.WorkingSet / 2 ** 20, own: x.WorkingSetPrivate / 2 ** 20, pss: 0, code: (x.WorkingSet - x.WorkingSetPrivate) / 2 ** 20, codePss: 0, commit: x.PrivateBytes / 2 ** 20 }] }))
}
function macSnap() {
  const all = JSON.parse(execFileSync('python3', ['-I', join(import.meta.dirname, 'macmem.py'), ...Object.values(role).map((r) => String(r.child.pid))]).toString())
  return Object.fromEntries(Object.entries(role).map(([k, r]) => [k, all[r.child.pid]]))
}
const mac = process.platform === 'darwin'
const snap = () => mac ? macSnap() : win ? winSnap() : Object.fromEntries(Object.entries(role).map(([k, r]) => [k, memory(r)]))
const res = { exe, cachedBefore: cached() }
try {
  const backend = start('backend', 'backend-entry', {
    ready: childReady,
    first: (c) => c.send({ __orcaBackendIpc: 'parent', portIds: [1], data: { type: 'bootstrap', config: {
      protocol: 1, requiredCapabilities: ['usage'], services: ['usage'], build: 'lab', paths: { userData: join(home, 'ud') }, appPath: out, isPackaged: false } } })
  })
  const host = { 'usage.catalog': { repoIds: ['r1'], worktreesByRepo: [] }, 'usage.claudeProfileDirs': [], 'usage.openCodeAccountDataDirs': [], 'usage.telemetry.enabled': false }
  backend.reply = (m) => { const d = m?.data; if (m?.__orcaBackendIpc === 'port-msg' && d?.method && d.id) post(backend, 1, { id: d.id, ok: true, result: host[d.method] ?? null, _meta: { runtimeId: 'lab' } }) }
  const roots = { claudeProjectsDir: join(home, '.claude/projects'), claudeProfileProjectsDirs: [], codexSessionsDir: join(home, '.codex/sessions'), wslHomeDirs: [] }
  const scanner = start('scanner', 'session-scanner-service-entry', {
    ready: (m) => m?.type === 'ready',
    first: (c) => c.send({ type: 'init', protocol: 2, sessionParseCache: null, sessionSearch: { databasePath: join(home, 'search.db'), settings: { enabled: true, historyDays: null }, roots } })
  })
  scanner.reply = (m) => { if (m?.type === 'sessions') res.sessions = (res.sessions ?? 0) + m.sessions.length; if (m?.type === 'sessionSearchRoots' && typeof m.id === 'number') scanner.child.send({ type: 'sessionSearchRoots', id: m.id, roots }) }
  const indexed = scanner.until((m) => m?.type === 'searchState' && m.idle && m.status?.phase === 'current', 'full index')
  const chat = start('chat', 'utility-worker-host-entry', { ready: childReady })
  const heavy = start('heavy', 'utility-worker-host-entry', { ready: childReady })
  await Promise.all([backend, scanner, chat, heavy].map((r) => r.ready))
  const loaded = (r, id) => r.until((m) => m?.__orcaBackendIpc === 'port-msg' && m.portId === id && m.data?.type === 'loaded', `worker ${id}`)
  const l = [loaded(chat, 1), loaded(heavy, 1)]
  const db = join(home, 'chat/agent-session-domain.db')
  const t1 = performance.now()
  chat.child.send({ __orcaBackendIpc: 'parent', portIds: [1], data: { type: 'spawn', id: 1, name: 'orca-journal-sql-reader', filename: '/x/journal-sql-reader-entry.js', workerData: { filename: db, originalFilename: db } } })
  heavy.child.send({ __orcaBackendIpc: 'parent', portIds: [1], data: { type: 'spawn', id: 1, name: 'orca-worktree-catalog', filename: '/x/worktree-catalog-worker-entry.js' } })
  await Promise.all(l)
  chat.ms.worker = performance.now() - t1
  if (!orders) { await sleep(6000) }
  res.started = snap()
  let n = 100
  const usage = async (method, params) => {
    const id = `u${n++}`
    const got = backend.until((m) => m?.data?.id === id && 'ok' in m.data, method)
    post(backend, 1, { id, method, params })
    const d = (await got).data
    if (!d.ok) throw new Error(`${method}: ${JSON.stringify(d.error)}`)
    return d.result
  }
  const ask = async (body) => {
    const id = n++
    const got = scanner.until((m) => m?.id === id && ['result', 'error'].includes(m.type) , body.operation)
    scanner.child.send({ type: 'request', id, ...body })
    const m = await got
    if (m.type === 'error') throw new Error(`${body.operation}: ${JSON.stringify(m).slice(0, 400)}`)
    return m
  }
  const worker = async (r, message, ok) => {
    let text = ''
    const got = r.until((m) => {
      if (m?.__orcaBackendIpc !== 'port-msg' || m.data?.type !== 'json-message') return false
      text += m.data.json
      if (m.data.more) return false
      const done = text
      text = ''
      r.answer = done
      return ok(done)
    }, 'worker answer')
    post(r, 1, { type: 'post', message })
    await got
    if (/"type":"(failed|listing:buildDetectedGitError)"/.test(r.answer)) throw new Error(r.answer.slice(0, 600))
    return r.answer
  }
  const read = (operation) => { const id = n++; return worker(chat, { id, operation }, (t) => t.includes(`"id":${id}`)) }
  const time = async (r, k, f) => { const t = performance.now(); const v = await f(); r.ms[k] = performance.now() - t; return v }
  const work = {
    backend: async () => {
      for (const p of ['claudeUsage', 'codexUsage']) {
        await usage(`${p}:setEnabled`, { enabled: true })
        const s = await time(backend, p, () => usage(`${p}:refresh`, { force: true }))
        if (s?.lastScanError || !s?.lastScanCompletedAt) throw new Error(`${p} ${JSON.stringify(s)}`)
        for (const range of ['7d', '30d', 'all']) res[p] = (await usage(`${p}:getSnapshot`, { scope: 'all', range }))?.summary
        for (const kind of ['model', 'project']) await usage(`${p}:getBreakdown`, { scope: 'all', range: 'all', kind })
        await usage(`${p}:getApiSpend`)
      }
    },
    scanner: async () => {
      const t = performance.now()
      const st = await indexed
      scanner.ms.index = performance.now() - t
      res.indexed = st.status?.filesIndexed
      const s = await time(scanner, 'scan', () => ask({ operation: 'scan', options: { limit: 500, executionHostId: 'local', wslHomeDirs: [] } }))
      res.scanWork = s.value?.work
      for (const query of ['terminal reattach', '"stale session"', 'daemon relay cursor', 'sha256 chunk']) {
        const h = await time(scanner, 'search', () => ask({ operation: 'searchSessions', request: { query, limit: 20 } }))
        res.hits = (res.hits ?? 0) + (h.value?.hits?.length ?? 0)
      }
      await ask({ operation: 'titles', requests: ls.claude.slice(0, 20).map((f) => ({ agent: 'claude', sessionId: f.id, transcriptPath: join(home, f.path) })) })
      await ask({ operation: 'firstPrompt', request: { agent: 'claude', filePath: join(home, ls.claude[0].path), sessionId: ls.claude[0].id } })
      await ask({ operation: 'subagents', request: { agent: 'claude', parentFilePath: join(home, ls.claude[0].path) } })
    },
    chat: async () => {
      const t = performance.now()
      for (const kind of ['records', 'sessions', 'forgotten-chats', 'deleted-chats']) await read({ kind: 'database', operation: { kind, after: null } })
      for (let c = 0; c < 6; c++) {
        const sessionId = `chat-${c}`
        await read({ kind: 'import-state', sessionId })
        res.page = (await read({ kind: 'domain-history', request: { sessionId, direction: 'hydrate', limit: 50, scope: 'every-agent' } })).length
        await read({ kind: 'domain-history', request: { sessionId, direction: 'before', cursor: { epoch: 'epoch-1', sequence: 60 }, limit: 50 } }).catch((e) => (res.before = String(e).slice(0, 300)))
        for (const op of [{ kind: 'latest-task-list' }, { kind: 'claude-history-head', sessionId }]) {
          await read({ kind: 'point', request: { sessionId, operation: op } }).catch((e) => ((res.points ??= {})[op.kind] = String(e).slice(0, 200)))
        }
        await read({ kind: 'database', operation: { kind: 'message-chats', messageId: `m-${c}` } })
      }
      chat.ms.reads = performance.now() - t
    },
    heavy: async () => {
      for (let i = 0; i < 5; i++) {
        const repo = { id: `r${i}`, path: `/repo/app-${i}`, displayName: `app-${i}`, addedAt: 1 }
        const gitWorktrees = Array.from({ length: 40 }, (_, w) => ({ path: w ? `/work/app-${i}/feature-${w}` : repo.path, head: 'a'.repeat(40), branch: `refs/heads/f-${w}`, isBare: false, isMainWorktree: !w }))
        const reqId = n++
        await worker(heavy, { type: 'listing:buildDetectedGit', reqId, repo, settings: { workspaceDir: '/work', nestWorkspaces: true, workspaceDirHistory: [] }, gitWorktrees, metaFlagsById: {}, importedPaths: { kind: 'empty', cacheKey: `k${i}` } }, (t) => t.includes(`"reqId":${reqId}`))
      }
    }
  }
  await Promise.all(Object.entries(work).map(([k, f]) => time(role[k], 'work', f)))
  if (!orders) await sleep(8000)
  res.worked = snap()
  res.cached = cached()
} catch (e) {
  res.error = String(e?.stack ?? e)
}
res.ms = Object.fromEntries(Object.entries(role).map(([k, r]) => [k, r.ms]))
for (const [k, r] of Object.entries(role)) {
  if (r.exit !== undefined) continue
  const gone = new Promise((f) => r.child.once('exit', f))
  if (k === 'scanner') r.child.send({ type: 'shutdown' })
  else r.child.kill('SIGTERM')
  await Promise.race([gone, sleep(20_000)])
  if (r.exit === undefined) r.child.kill('SIGKILL')
}
writeFileSync(join(out, 'result.json'), JSON.stringify(res, null, 1))
console.log(JSON.stringify(res))
process.exit(res.error ? 1 : 0)
