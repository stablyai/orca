import { runOpenCodeWslTextTask } from '@repo/src/main/opencode/text-tasks/wsl/opencode-wsl-text-task'
import { spawnSourceControlAgent } from '@repo/src/main/text-generation/execution/source-control-agent-launch'
import { spawnSync } from 'node:child_process'
// args: dir n concurrency mode(none|kill) maxKillMs
const [, , dir, nS, cS, mode, maxS, minS] = process.argv
const n = Number(nS), conc = Number(cS), max = Number(maxS ?? 0), min = Number(minS ?? 0)
console.warn = () => {}
const DISTRO = process.env.F41_DISTRO ?? 'qarun'
const rows: any[] = []
async function one(i: number) {
  let runs = 0
  let raw = ''
  let killedAt = -1
  const t0 = Date.now()
  let ok = true
  let err = ''
  const spawnAgent = (input: any) => {
    const child = spawnSourceControlAgent(input)
    runs++
    if (runs === 1) {
      child.stdout?.on('data', (c) => { raw += c })
      if (mode === 'pid') {
        // from the moment the guest names its pid: the gap before the running marker
        let armed = false
        child.stdout?.on('data', () => {
          if (armed || !/ORCA-GUEST-HELPERS \d+/.test(raw)) return
          armed = true
          const go = () => { if (child.exitCode === null) { killedAt = Date.now() - t0; try { process.kill(child.pid!) } catch { killedAt = -1 } } }
          const at = min + Math.floor(Math.random() * (max - min))
          if (at <= 0) go(); else setTimeout(go, at)
        })
      }
      if (mode === 'kill') {
        const at = min + Math.floor(Math.random() * (max - min))
        setTimeout(() => { if (child.exitCode === null) { killedAt = Date.now() - t0; try { process.kill(child.pid!) } catch { killedAt = -1 } } }, at)
      }
    }
    return child
  }
  try {
    await runOpenCodeWslTextTask(
      { distro: DISTRO, cwd: '\\\\wsl.localhost\\' + DISTRO + dir.replaceAll('/', '\\'), binary: dir + '/opencode', prefixArgs: [], prompt: 'run-' + i + '-' + process.pid, runArgs: ['--model', 'a/b'], signal: new AbortController().signal, timeoutMs: 60000, operation: 'commit-message' } as any,
      { spawnAgent: spawnAgent as any, prepare: async () => ({ node: dir + '/node', helper: dir + '/entry.cjs' }) }
    )
  } catch (e: any) { ok = false; err = String(e.message) }
  rows.push({ i, runs, ok, err, killedAt, pid: /ORCA-GUEST-HELPERS \d+/.test(raw), marker: raw.includes('TASK-RUNNING'), ms: Date.now() - t0 })
}
let next = 0
void Promise.all(Array.from({ length: conc }, async () => { while (next < n) await one(next++) })).then(() => {
  const w = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'cat', dir + '/requests.log'], { encoding: 'utf8' })
  const count = new Map<string, number>()
  for (const l of w.stdout.split('\n')) { const m = l.match(/run-(\d+)-(\d+)/); if (m && Number(m[2]) === process.pid) count.set(m[1], (count.get(m[1]) ?? 0) + 1) }
  const tally: Record<string, number> = {}
  for (const r of rows) { r.req = count.get(String(r.i)) ?? 0; const k = JSON.stringify({ killed: r.killedAt >= 0, pid: r.pid, marker: r.marker, spawned: r.runs, req: r.req, ok: r.ok }); tally[k] = (tally[k] ?? 0) + 1 }
  console.log('TALLY ' + mode); for (const [k, v] of Object.entries(tally)) console.log(v, k)
  console.log('ms p50', rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1])
  console.log('DOUBLE', JSON.stringify(rows.filter((r) => r.req > 1).slice(0, 12)))
  process.exit(0)
})
