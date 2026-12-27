import { appendFileSync } from 'node:fs'
import { installMainProcessLaunchers } from '@repo/src/main/startup/main-process-launchers'
import { spawnProcessOnWorkerThread, whenSpawnWorkerReady } from '@repo/src/main/worker-thread-child-process/worker-thread-child-process'
import { getWslHomeAsync, listRunningWslDistrosAsync, listWslDistrosAsync } from '@repo/src/main/wsl/discovery/distro-catalog'
import { readWslInstallation } from '@repo/src/main/wsl/discovery/wsl-installation'
import { readWslDistroRunningState } from '@repo/src/main/wsl/discovery/wsl-background-distro-gate'
import { readRunningWslHomeDirsUnlessStopped } from '@repo/src/main/wsl/discovery/wsl-home-unless-stopped'
import { runAsWslUserAct } from '@repo/src/main/wsl/discovery/wsl-user-act-scope'
const say = (o: unknown) => appendFileSync(process.env.QA_SLOW_DIR + '/said.log', JSON.stringify(o) + '\n')
const [what, hold] = [process.env.QA_WHAT!, Number(process.env.QA_HOLD ?? 0)]
const asks: Record<string, () => Promise<unknown>> = {
  running: () => listRunningWslDistrosAsync({ requireConfirmed: true }),
  installed: () => listWslDistrosAsync(),
  state: () => readWslDistroRunningState('qastop'),
  homes: () => readRunningWslHomeDirsUnlessStopped(),
  home: () => runAsWslUserAct('qastop', () => getWslHomeAsync('qastop'))
}
async function go() {
  setInterval(() => {}, 1000)
  installMainProcessLaunchers()
  say({ installation: await readWslInstallation(), worker: await whenSpawnWorkerReady() })
  let last = performance.now(), longest = 0
  setInterval(() => { const n = performance.now(); longest = Math.max(longest, n - last); last = n }, 5)
  await new Promise((r) => setTimeout(r, 1500)); longest = 0
  const block = () => { const c = spawnProcessOnWorkerThread({ program: process.env.SystemRoot + '\\System32\\cmd.exe', args: ['/d', '/c', 'rem', 'QA-HOLD'] } as any); c.on('error', () => {}) }
  const after = process.env.QA_AFTER === '1'
  if (hold && !after) { block(); await new Promise((r) => setTimeout(r, 100)) }
  const t = Date.now(); say({ asked: what, at: t }); if (hold && after) setTimeout(block, 50)
  const answer = await asks[what]().then((a) => ({ answer: a ?? null }), (e) => ({ error: String(e?.message ?? e).slice(0, 300) }))
  const ms = Date.now() - t; await new Promise((r) => setTimeout(r, 50)); say({ done: what, ms, longestMainBlockMs: Math.round(longest), ...answer })
}
go().catch((e) => say({ broke: String(e?.stack ?? e).slice(0, 900) })).finally(() => setTimeout(() => process.exit(0), 300))
