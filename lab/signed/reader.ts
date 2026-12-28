/* LAB ONLY: four reads together, three times, through the shared reader code. reader <case> */
import { ChildProcess, spawn } from 'node:child_process'
import { runPsInProcess } from './src/shared/process-observation/darwin/libproc-process-table'
import { loadLibprocAddon } from './src/shared/process-observation/darwin/libproc-addon'

const spawned: string[] = []
const proto = ChildProcess.prototype as unknown as { spawn: (o: { file: string }) => unknown }
const real = proto.spawn
proto.spawn = function (o) {
  spawned.push(o.file)
  return real.call(this, o)
}
const warnings: string[] = []
console.warn = (...a: unknown[]) => void warnings.push(a.join(' '))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function main() {
  const kids = [1, 2, 3, 4].map(() => spawn('/bin/sleep', ['300'], { stdio: 'ignore' }))
  await sleep(200)
  spawned.length = 0
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C', TZ: 'UTC0' }
  const steps: unknown[] = []
  for (const wait of process.env.SHORT ? [0, 2000, 6000] : [0, 2000, 68000]) {
    await sleep(wait)
    const at = performance.now()
    const psBefore = spawned.filter((f) => /ps$/.test(f)).length
    const got = await Promise.all(
      kids.map(async (k) => {
        const r = await runPsInProcess(['-o', 'pid=,ppid=,pgid=,lstart=', '-p', String(k.pid)], { env, timeoutMs: 2000 })
        const right = r?.code === 0 && r.stdout.trim().startsWith(`${k.pid} ${process.pid} `)
        return { answer: right ? 'right' : r?.stalled ? 'stalled' : r?.timedOut ? 'timed out' : JSON.stringify(r), ms: Math.round(performance.now() - at) }
      })
    )
    steps.push({ after: wait, answers: got.map((g) => g.answer), ms: Math.max(...got.map((g) => g.ms)), ps: spawned.filter((f) => /ps$/.test(f)).length - psBefore })
  }
  kids.forEach((k) => k.kill('SIGKILL'))
  const addon = loadLibprocAddon()
  console.log(`READER ${JSON.stringify({ case: process.argv[2] ?? process.argv.at(-1), side: process.env.SIDE, runtime: process.env.RT, steps, helperStarts: spawned.filter((f) => !/ps$/.test(f)).length, helperInUse: addon?.isOutOfProcessHelper, warnings })}`)
  process.exit(0)
}
void main()
