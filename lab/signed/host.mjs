// LAB ONLY, runs as the SSH host's user: five chats on the installed server, and every process it starts meanwhile.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
const H = process.env.HOME,
  Q = createRequire(import.meta.url)('./params.cjs'),
  m = JSON.parse(readFileSync(`${H}/.orca/orca-runtime.json`)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (!Number.isInteger(m.pid) || m.pid < 2) {
  throw new Error('no server')
}
const rpc = (method, params = null) =>
  new Promise((ok, no) => {
    const s = createConnection(m.transports.find((t) => t.kind === 'unix').endpoint)
    let b = ''
    s.on('error', no)
    s.on('connect', () => s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`))
    s.on('data', (d) => {
      b += d
      if (!b.endsWith('\n')) {
        return
      }
      const l = b.trim().split('\n').map((x) => JSON.parse(x)).find((x) => !x._keepalive)
      if (l) {
        s.destroy()
        l.ok ? ok(l.result) : no(new Error(method + JSON.stringify(l.error)))
      }
    })
  })
const ps = (...a) => execFileSync('/bin/ps', ['-ww', ...a], { encoding: 'utf8' })
process.kill(m.pid, 'SIGUSR1')
let page
for (let i = 0; i < 100 && !page; i++) {
  await sleep(200)
  page = await fetch('http://127.0.0.1:9229/json').then((r) => r.json(), () => null)
}
const ws = new WebSocket(page[0].webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const evaluate = (expression) =>
  new Promise((ok) => {
    const me = ++id
    const on = (e) => {
      const d = JSON.parse(e.data)
      if (d.id === me) {
        ws.removeEventListener('message', on)
        ok(d.result?.result?.value ?? JSON.stringify(d.result))
      }
    }
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id: me, method: 'Runtime.evaluate', params: { expression, includeCommandLineAPI: true, returnByValue: true } }))
  })
const patched = await evaluate(
  `(() => { const P = require('node:child_process').ChildProcess.prototype, real = P.spawn; globalThis.__lab = []; P.spawn = function (o) { globalThis.__lab.push([o.file, ...(o.args ?? []).slice(1)].join(' ').slice(0, 300)); return real.call(this, o) }; return process.pid })()`
)
const out = { patched: patched === m.pid, server: ps('-o', 'args=', '-p', String(m.pid)).trim() }
mkdirSync(`${H}/proj`, { recursive: true })
await rpc('settings.update', { nativeChatResumeWorkOnRestart: true })
await rpc('repo.add', { path: `${H}/proj`, kind: 'folder' })
const wt = (await rpc('worktree.list', {})).worktrees[0].id
const turns = () => count('TURN complete') - had.complete
const count = (what) => (existsSync(`${H}/kiro.log`) ? readFileSync(`${H}/kiro.log`, 'utf8').split(what).length - 1 : 0)
const had = { begin: count('TURN begin'), complete: count('TURN complete') }
const t0 = Date.now()
out.made = []
for (let i = 0; i < 5; i++) {
  const made = await rpc(
    'agentSession.create',
    Q.structuredAgentSessionCreateParams({
      sessionId: randomUUID(),
      worktree: `id:${wt}`,
      agent: 'kiro',
      randomUuid: randomUUID,
      firstMessage: { clientMessageId: randomUUID(), body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'count please' }] } }
    })
  )
  out.made.push(made.ok ?? made)
}
const started = () => count('TURN begin') - had.begin
while (started() < 5 && Date.now() - t0 < 90000) {
  await sleep(50)
}
out.allStartedMs = Date.now() - t0
out.started = started()
while (turns() < 5 && Date.now() - t0 < 120000) {
  await sleep(500)
}
out.answered = turns()
out.spawned = JSON.parse(await evaluate('JSON.stringify(globalThis.__lab)'))
out.children = ps('-axo', 'pid=,ppid=,args=').split('\n').filter((l) => Number(l.trim().split(/\s+/)[1]) === m.pid).map((l) => l.trim())
const logs = readdirSync(`${H}/.orca-remote`, { recursive: true }).filter((f) => f.endsWith('.log'))
out.warnings = logs.flatMap((f) => readFileSync(`${H}/.orca-remote/${f}`, 'utf8').split('\n').filter((l) => /process-table|process-query/.test(l)).map((l) => `${f}: ${l.slice(0, 300)}`))
out.logs = logs
console.log(`HOST ${JSON.stringify(out)}`)
appendFileSync(`${H}/host.json`, `${JSON.stringify(out)}\n`)
process.exit(0)
