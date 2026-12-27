import { runOpenCodeWslTextTask } from '@repo/src/main/opencode/text-tasks/wsl/opencode-wsl-text-task'
import { spawnSourceControlAgent } from '@repo/src/main/text-generation/execution/source-control-agent-launch'
import { spawn, spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
// args: dir n concurrency mode max min [attach]; modes: none, kill (from the start), pid (from the pid line), close (stdout closed, from the start), closepid,
// freeze (guest stopped at the pid line for max ms), silent (no output reaches Orca, killed after max ms), silentpid (no output after the pid line)
const [, , dir, nS, cS, mode, maxS, minS, server] = process.argv
const n = Number(nS), conc = Number(cS), max = Number(maxS ?? 0), min = Number(minS ?? 0)
console.warn = () => {}
const DISTRO = process.env.F41_DISTRO ?? 'qarun'
const PID = /ORCA-GUEST-HELPERS (\d+)\n/
const rows: any[] = []
const began = new Set<string>()
const frozen = new Set<string>()
const suspended = new Map<string, string>()
let suspender: any = null
const wslLines = (args: string[], until: RegExp, each: (l: string) => void) => new Promise<{ child: any; hit: string }>((done, no) => {
  const child = spawn('wsl.exe', ['-d', DISTRO, '--cd', dir, '--exec', dir + '/node', ...args], { stdio: 'pipe' })
  let rest = '', all = ''
  child.stderr.on('data', (c) => { all += c })
  child.stdout.on('data', (c) => { rest += c; const ls = rest.split('\n'); rest = ls.pop()!; for (const l of ls) { all += l; each(l); const m = until.exec(l); if (m) done({ child, hit: m[1] ?? '' }) } })
  setTimeout(() => no(new Error('no answer from ' + args[0] + ': ' + all.slice(0, 300))), 30000).unref()
})
const killTree = (child: any, r: any) => { if (child.exitCode !== null) return; try { process.kill(child.pid!); r.killedAt = Date.now() - r.t0 } catch {} }
async function one(i: number, helper: any, url: string) {
  const r: any = { i, t0: Date.now(), runs: 0, killedAt: -1, closedAt: -1, raw: '', token: '', ok: true, err: '' }
  const at = min + Math.floor(Math.random() * (max - min))
  const close = (child: any) => { if (child.exitCode === null) { r.closedAt = Date.now() - r.t0; child.stdout.destroy() } }
  const spawnAgent = (input: any) => {
    const child: any = spawnSourceControlAgent(input)
    if (++r.runs > 1) return child
    r.token = /\.run\.([0-9a-f-]{36})/.exec(JSON.stringify(input))?.[1] ?? ''
    let armed = false
    const pidLine = (act: (pid: string) => void) => { const m = PID.exec(r.raw); if (m && !armed) { armed = true; act(m[1]) } }
    const real = child.stdout
    if (mode === 'silent' || mode === 'silentpid') {
      const shown = new PassThrough()
      real.on('data', (c: Buffer) => { const had = PID.test(r.raw); r.raw += c; if (mode === 'silentpid' && !had) shown.write(c) })
      real.on('close', () => shown.end())
      Object.defineProperty(child, 'stdout', { value: shown })
      setTimeout(() => killTree(child, r), max)
      return child
    }
    real.on('data', (c: Buffer) => {
      r.raw += c
      pidLine((pid) => {
        r.pidAt = Date.now()
        if (mode === 'pid') { if (at <= 0) killTree(child, r); else setTimeout(() => killTree(child, r), at) }
        if (mode === 'closepid') setTimeout(() => close(child), at)
        if (mode === 'suspend') { r.wsl = String(child.pid); suspender.stdin.write(child.pid + '\n') }
        if (mode === 'freeze') { r.guest = pid; helper.stdin.write(`freeze ${pid} ${max}\n`) }
      })
    })
    if (mode === 'kill') setTimeout(() => killTree(child, r), at)
    if (mode === 'close') setTimeout(() => close(child), at)
    return child
  }
  try {
    const text = await runOpenCodeWslTextTask(
      { distro: DISTRO, cwd: '\\\\wsl.localhost\\' + DISTRO + dir.replaceAll('/', '\\'), binary: dir + '/opencode', prefixArgs: [], prompt: 'run-' + i + '-' + process.pid, runArgs: ['--model', 'a/b', ...(url ? ['--attach', url] : [])], signal: new AbortController().signal, timeoutMs: 60000, operation: url ? 'conversation-name' : 'commit-message' } as any,
      { spawnAgent: spawnAgent as any, prepare: async () => ({ node: dir + '/node', helper: dir + '/entry.cjs' }) }
    )
    r.text = text
  } catch (e: any) { r.ok = false; r.err = String(e.stage ?? '') + ' ' + String(e.message) }
  r.ms = Date.now() - r.t0
  rows.push(r)
}
async function go() {
  if (mode === 'suspend') await new Promise<void>((done, no) => {
    suspender = spawn('pwsh', ['-NoProfile', '-File', process.env.F41_SUSPEND!], { stdio: 'pipe', windowsHide: true }); let rest = ''
    suspender.stdout.on('data', (c: any) => { rest += c; const ls = rest.split(/\r?\n/); rest = ls.pop()!; for (const l of ls) { if (l === 'READY') done(); const m = /^SUSPENDED (\d+) (.*)/.exec(l); if (m) suspended.set(m[1], m[2].trim()) } })
    let bad = ''; suspender.stderr.on('data', (c: any) => { bad += c }); setTimeout(() => no(new Error('no suspender ' + bad.slice(0, 400))), 40000).unref()
  })
  if (mode === 'silent' || mode === 'suspend') spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'touch', dir + '/slow'])
  const { child: helper } = await wslLines([dir + '/helper.js'], /^READY/, (l) => { const m = /^BEGAN \.run\.(\S+)\.began/.exec(l); if (m) began.add(m[1]); const f = /^FROZEN (\d+)/.exec(l); if (f) frozen.add(f[1]) })
  const own = server === 'attach' ? await wslLines([dir + '/opencode', 'serve'], /listening on (\S+)/, () => {}) : null
  let next = 0
  const stopAt = Date.now() + 420000
  await Promise.all(Array.from({ length: conc }, async () => { while (next < n && Date.now() < stopAt) await one(next++, helper, own?.hit ?? '') }))
  // a guest that outlived its wsl.exe may still send its prompt
  await new Promise((d) => setTimeout(d, 8000))
  const w = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'cat', dir + '/requests.log'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const sent = new Map<string, number[]>()
  for (const l of w.stdout.split('\n')) { const m = l.match(/^(\d+) run-(\d+)-(\d+)/); if (m && Number(m[3]) === process.pid) sent.set(m[2], [...(sent.get(m[2]) ?? []), Number(m[1])]) }
  const tally: Record<string, number> = {}
  for (const r of rows) {
    r.sent = sent.get(String(r.i)) ?? []; r.pid = PID.test(r.raw); r.marker = r.raw.includes('TASK-RUNNING'); r.mark = began.has(r.token)
    const k = JSON.stringify({ killed: r.killedAt >= 0, closed: r.closedAt >= 0, frozen: frozen.has(r.guest), suspended: suspended.has(r.wsl), pid: r.pid, marker: r.marker, mark: r.mark, spawned: r.runs, sent: r.sent.length, ok: r.ok }); tally[k] = (tally[k] ?? 0) + 1
  }
  const c = (f: (r: any) => unknown) => rows.filter(f).length
  const p = (v: number[]) => { v.sort((a, b) => a - b); return v.length ? [0.05, 0.5, 0.95].map((x) => v[Math.floor(v.length * x)]) : [] }
  console.log('TALLY ' + mode + (server ? ' ' + server : '')); for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(v, k)
  console.log('SUM ' + JSON.stringify({ n: rows.length, sent0: c((r) => r.sent.length === 0), sent1: c((r) => r.sent.length === 1), sent2: c((r) => r.sent.length > 1), text: c((r) => r.ok), error: c((r) => !r.ok), errorNothingSent: c((r) => !r.ok && !r.sent.length), textNothingSent: c((r) => r.ok && !r.sent.length), hit: c((r) => r.killedAt >= 0 || r.closedAt >= 0 || frozen.has(r.guest) || suspended.has(r.wsl)), markWritten: c((r) => r.mark), sentByGuestWithoutMark: c((r) => r.token && r.runs === 1 && r.sent.length && !r.mark), viaNode: c((r) => r.runs > 1) }))
  console.log('ms p5/p50/p95', JSON.stringify(p(rows.map((r) => r.ms))), 'REQ-AFTER-PID', JSON.stringify(p(rows.filter((r) => r.pidAt && r.sent.length && r.runs === 1).map((r) => r.sent[0] - r.pidAt))))
  const brief = (r: any) => ({ i: r.i, ms: r.ms, killedAt: r.killedAt, closedAt: r.closedAt, runs: r.runs, mark: r.mark, sentAt: r.sent.map((t: number) => t - r.t0), err: r.err, raw: r.raw.slice(0, 120) })
  console.log('DOUBLE', JSON.stringify(rows.filter((r) => r.sent.length > 1).slice(0, 12).map(brief)))
  console.log('ERROR NOTHING SENT', JSON.stringify(rows.filter((r) => !r.ok && !r.sent.length).slice(0, 8).map(brief)))
  if (suspender) { console.log('SUSPENDED ' + JSON.stringify([...suspended].slice(0, 4))); suspender.stdin.end() }
  spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'rm', '-f', dir + '/slow'])
  helper.stdin.end(); own?.child.kill()
}
go().then(() => process.exit(0), (e) => { console.log('DRIVER BROKE ' + (e?.stack ?? e)); process.exit(1) })
