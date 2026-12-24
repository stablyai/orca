// Runs inside a self-signed Orca.app stand-in and drives the real launcher; see run-launchd-daemon-proof.mjs.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { START_TIME_TOLERANCE_MS } from '../../../../src/main/daemon/endpoint/identity/daemon-process-start-time'
import { spawnProvider } from './launchd-daemon-session'
import { measurePerformance } from './launchd-performance-proof'
import { proveOneStrike } from './launchd-one-strike-proof'
import { recordPrivacy } from './launchd-privacy-proof'
import {
  check,
  codeIdentity,
  memoryMb,
  run,
  runtimeOf,
  startTimeSkewMs,
  type Runtime
} from './macos-process-inspection'
import {
  appPath,
  jitPath,
  fallbacks,
  freshProfile,
  launch,
  phase,
  plantBrokenBunCopy,
  prepareCopy,
  profile,
  proveIdentity,
  report,
  reportPath,
  selectRuntime,
  stop
} from './launchd-proof-app'

async function lifecycle(): Promise<void> {
  freshProfile('lifecycle')
  selectRuntime('node')
  const node = await launch()
  await proveIdentity(node.session, 'node')
  await node.session.openShell('kept')
  const shellPid = await node.session.shell('kept', 'echo $PPID $$')
  const nodePid = node.session.pid
  node.session.release()

  // Opting in or out, a new percentage, a tripped breaker and a kill switch all only change what the
  // resolver returns. None may move open terminals: a handover costs them Local Network (#63342).
  selectRuntime('bun-jit')
  const adopted = await launch()
  check(adopted.session.pid === nodePid, 'turning Bun on keeps the running Node daemon')
  adopted.session.release()

  await prepareCopy('bun-jit')
  profile.version = '1.0.1'
  const upgraded = await launch()
  await proveIdentity(upgraded.session, 'bun-jit')
  await upgraded.session.openShell('kept')
  check(
    (await upgraded.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the Node daemon hands its live terminal to the Bun daemon'
  )
  await upgraded.session.openShell('fresh')
  check(
    (await upgraded.session.shell('fresh', 'echo $((6*7))')) === '42',
    'Bun serves a new terminal'
  )
  check(
    (await upgraded.session.shell(
      'fresh',
      'env | grep -cE "^(BUN_|ORCA_APP_RESOURCES|ORCA_TERMINAL_HOST_BIN)"'
    )) === '0',
    'Bun-only variables do not reach the shell'
  )
  await spawnProvider(upgraded.session, profile.userData)

  // An update replaces the app bundle under the running daemon.
  const parked = `${appPath}.replaced`
  const bunPid = upgraded.session.pid
  renameSync(appPath, parked)
  try {
    await upgraded.session.openShell('after-update')
    check(
      (await upgraded.session.shell('after-update', 'echo $((6*7))')) === '42',
      'Bun opens a terminal while the app bundle is gone'
    )
    check(
      codeIdentity(bunPid).identifier === 'com.stablyai.orca',
      'its identity survives the replacement'
    )
  } finally {
    renameSync(parked, appPath)
  }
  upgraded.session.release()

  selectRuntime('node')
  const kept = await launch()
  check(kept.session.pid === bunPid, 'turning Bun off keeps the running Bun daemon')
  await kept.session.openShell('kept')
  check(
    (await kept.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'its terminal keeps the same shell'
  )
  kept.session.release()

  // The next update is what returns it to Node, with the same terminal.
  profile.version = '1.0.2'
  const downgraded = await launch()
  await proveIdentity(downgraded.session, 'node')
  await downgraded.session.openShell('kept')
  check(
    (await downgraded.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the Bun daemon hands its live terminal back to Node'
  )
  await stop(downgraded.session)
}

async function proveFailOpen(kind: 'exits' | 'hangs'): Promise<void> {
  freshProfile(`failopen-${kind}`)
  fallbacks.length = 0
  selectRuntime('bun-jit')
  plantBrokenBunCopy(kind)
  const { session, readyMs } = await launch()
  await proveIdentity(session, 'node')
  check(readyMs < 45_000, `Node answers ${readyMs} ms after a Bun daemon that ${kind}`)
  check(fallbacks.length === 1, `the failure reaches the circuit breaker (${fallbacks.join()})`)
  await session.openShell('fallback')
  check(
    (await session.shell('fallback', 'echo $((6*7))')) === '42',
    'the fallback serves a terminal'
  )
  report[`failOpen-${kind}`] = { readyMs, fallbacks: [...fallbacks] }
  await stop(session)
}

async function measure(): Promise<void> {
  const samples: Record<Runtime, { readyMs: number; footprint: number; rss: number }[]> = {
    node: [],
    'bun-jit': []
  }
  freshProfile('measure')
  await prepareCopy('node')
  await prepareCopy('bun-jit')
  for (let pair = 0; pair < 6; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']
    for (const runtime of order) {
      selectRuntime(runtime)
      const { session, readyMs } = await launch()
      check(runtimeOf(session.pid) === runtime, `pair ${pair} measures ${runtime}`)
      await session.openShell('measured')
      await session.shell('measured', 'echo $((6*7))')
      await delay(5_000)
      samples[runtime].push({ readyMs, ...memoryMb(session.pid) })
      await stop(session)
    }
  }
  report.samples = samples
}

/** First launch of an app version: the helper must be copied and verified before it can start. */
async function measureColdLaunches(): Promise<void> {
  const cold: Record<Runtime, { readyMs: number; served: Runtime }[]> = { node: [], 'bun-jit': [] }
  for (let pair = 0; pair < 6; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']
    for (const runtime of order) {
      freshProfile(`cold-${runtime}`)
      selectRuntime(runtime)
      fallbacks.length = 0
      const { session, readyMs } = await launch()
      const served = runtimeOf(session.pid)
      const skewMs = startTimeSkewMs(
        session.pid,
        session.client.getDaemonIdentity()?.startedAtMs ?? 0
      )
      check(
        skewMs < START_TIME_TOLERANCE_MS,
        `a cold ${served} daemon can be identified by its start time (${Math.round(skewMs)} ms off)`
      )
      cold[runtime].push({ readyMs, served })
      await stop(session)
      if (served !== runtime) {
        check(fallbacks.length === 0, 'a slow copy is not blamed on Bun')
        await delay(30_000)
        const next = await launch()
        check(
          runtimeOf(next.session.pid) === runtime,
          `the launch after a slow copy uses ${runtime}`
        )
        await stop(next.session)
      }
    }
  }
  report.cold = cold
}

async function main(): Promise<void> {
  if (phase === 'privacy-node') {
    await recordPrivacy('node')
  } else if (phase === 'privacy-bun-jit') {
    await recordPrivacy('bun-jit')
  } else if (phase === 'privacy-fallback') {
    await recordPrivacy('fallback')
  } else if (phase === 'strike-exits') {
    await proveOneStrike('exits')
  } else if (phase === 'strike-hangs') {
    await proveOneStrike('hangs')
  } else if (phase === 'strike-planted') {
    await proveOneStrike('planted')
  } else if (phase === 'performance') {
    await measurePerformance()
  } else {
    check(existsSync(jitPath), 'the app ships the Bun runtime')
    await lifecycle()
    await proveFailOpen('exits')
    await proveFailOpen('hangs')
    await measure()
    await measureColdLaunches()
  }
}

main()
  .catch((error: unknown) => {
    console.error(error)
    report.error = String(error)
    const log = join(profile.userData, 'logs')
    console.error(
      existsSync(log) ? run('/bin/sh', ['-c', `tail -n 60 "${log}"/*`]) : 'no daemon log'
    )
    process.exitCode = 1
  })
  .finally(() => {
    writeFileSync(reportPath, JSON.stringify(report, null, 2))
    console.log(readFileSync(reportPath, 'utf8'))
    process.exit()
  })
