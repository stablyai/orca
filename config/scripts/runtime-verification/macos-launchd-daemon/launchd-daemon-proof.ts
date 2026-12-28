// Runs inside a self-signed Orca.app stand-in and drives the real launcher; see run-launchd-daemon-proof.mjs.
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { claimReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { START_TIME_TOLERANCE_MS } from '../../../../src/main/daemon/endpoint/identity/daemon-process-start-time'
import { spawnProvider } from './launchd-daemon-session'
import { explainMemory, measureLight, measurePerformance } from './launchd-performance-proof'
import { proveDelivery, proveTrust } from './launchd-jit-delivery-proof'
import { proveOneCrash, proveOneStrike } from './launchd-one-strike-proof'
import { measureTail } from './launchd-tail-proof'
import { askInTerminal, countForks, moveBunToBun } from './launchd-update-proof'
import { watchRegistrations } from './launchd-registration-proof'
import {
  countStandbyForks,
  logSteps,
  prepareAsOtherOrca,
  proveStandbyEdges,
  withSteps
} from './launchd-standby-proof'
import { proveStartEvents } from './launchd-start-event-proof'
import { recordPrivacy } from './launchd-privacy-proof'
import {
  check,
  codeIdentity,
  isAlive,
  memoryMb,
  run,
  runtimeOf,
  startTimeSkewMs,
  type Runtime
} from './macos-process-inspection'
import {
  appPath,
  fallbacks,
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  launch,
  phase,
  plantBrokenJitCopy,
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
  profile.version = INSTALLED_VERSION
  selectRuntime('node')
  // Node's first copy can take longer than a launch waits on a slow Intel runner; `cold` measures that.
  const copying = performance.now()
  await prepareCopy('node')
  console.log(`[lifecycle] Node's first copy took ${Math.round(performance.now() - copying)} ms`)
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
  profile.version = JIT_VERSION
  const upgraded = await launch()
  await proveIdentity(upgraded.session, 'bun-jit')
  await upgraded.session.openShell('kept')
  check(
    (await upgraded.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the Node daemon hands its live terminal to the Bun daemon'
  )
  await upgraded.session.openShell('fresh')
  for (const [cols, rows] of [
    [132, 43],
    [61, 17],
    [80, 24]
  ]) {
    await upgraded.session.client.request('resize', { sessionId: 'fresh', cols, rows })
    check(
      (await upgraded.session.shell('fresh', 'stty size')) === `${rows} ${cols}`,
      `Bun resizes a terminal to ${cols}x${rows}`
    )
  }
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
  profile.version = '1.4.326'
  const downgraded = await launch()
  await proveIdentity(downgraded.session, 'node')
  await downgraded.session.openShell('kept')
  check(
    (await downgraded.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the Bun daemon hands its live terminal back to Node'
  )
  await stop(downgraded.session)
  profile.version = JIT_VERSION
}

async function proveFailOpen(kind: 'exits' | 'hangs'): Promise<void> {
  freshProfile(`failopen-${kind}`)
  fallbacks.length = 0
  selectRuntime('bun-jit')
  await plantBrokenJitCopy(kind)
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

/** The first two daemon starts after an update, with the JIT helper fetched ahead or without it. */
async function measureColdLaunch(runtime: Runtime): Promise<void> {
  freshProfile(`cold-${runtime}`)
  const root = getMacDaemonBundleRoot(profile.userData)
  const fetchStartedAt = performance.now()
  if (runtime === 'bun-jit') {
    await prepareCopy('bun-jit')
  }
  const fetchMs = Math.round(performance.now() - fetchStartedAt)
  const lookupStartedAt = performance.now()
  const isReady = Boolean(await claimReadyMacDaemonJitCopy(root, JIT_VERSION))
  const lookupMs = Number((performance.now() - lookupStartedAt).toFixed(2))
  check(isReady === (runtime === 'bun-jit'), 'only a fetched helper is ready')
  selectRuntime(runtime)
  const first = await launch()
  const forkReasons = [getLastMacDaemonForkReason()]
  check(runtimeOf(first.session.pid) === runtime, `the first start uses ${runtime}`)
  const skewMs = startTimeSkewMs(
    first.session.pid,
    first.session.client.getDaemonIdentity()?.startedAtMs ?? 0
  )
  check(skewMs < START_TIME_TOLERANCE_MS, `it can be identified by its start time (${skewMs} ms)`)
  await stop(first.session)
  const second = await launch()
  forkReasons.push(getLastMacDaemonForkReason())
  check(runtimeOf(second.session.pid) === runtime, `the second start uses ${runtime}`)
  await stop(second.session)
  const cold = {
    runtime,
    firstMs: first.readyMs,
    secondMs: second.readyMs,
    lookupMs,
    fetchMs,
    forkReasons
  }
  report.cold = cold
  console.log(`[cold] ${JSON.stringify(cold)}`)
  // The fork fallback runs Node too, so the runtime alone would not show it.
  check(
    forkReasons.every((reason) => reason === null),
    `neither start fell back to a fork (${forkReasons.join(', ')})`
  )
}

/** SIGTERM to daemons 0 to 600 ms after they answer, a third of them with a terminal. */
async function endYoungDaemons(): Promise<void> {
  for (const runtime of ['node', 'bun-jit'] as const) {
    freshProfile(`young-${runtime}`)
    selectRuntime(runtime)
    await prepareCopy(runtime)
    const took: number[] = []
    for (let n = 0; n < 60; n++) {
      const { session } = await launch()
      const { pid } = session
      check(runtimeOf(pid) === runtime, `young ${n} runs on ${runtime}`)
      if (n % 3 === 2) {
        await session.openShell('young')
      }
      await delay([0, 50, 150, 300, 600][n % 5])
      const startedAt = performance.now()
      process.kill(pid, 'SIGTERM')
      while (isAlive(pid) && performance.now() - startedAt < 10_000) {
        await delay(20)
      }
      if (isAlive(pid)) {
        console.log(
          `[young] ${runtime} ${n}: ${pid} STILL THERE after 10 s\n${run('/bin/sh', ['-c', `sudo /usr/bin/sample ${pid} 2 2>&1 | head -400; ps -o stat=,etime=,time= -p ${pid}; tail -5 "${profile.userData}"/logs/daemon.log`])}`
        )
        while (isAlive(pid) && performance.now() - startedAt < 60_000) {
          await delay(200)
        }
        if (isAlive(pid)) {
          process.kill(pid, 'SIGKILL')
        }
      }
      took.push(Math.round(performance.now() - startedAt))
      session.release()
      await delay(300)
    }
    console.log(`[young] ${runtime} ${took.join(' ')}`)
    check(Math.max(...took) < 10_000, `60 young ${runtime} daemons end within 10 s of SIGTERM`)
  }
}

async function main(): Promise<void> {
  logSteps()
  if (phase === 'starts') {
    await proveStartEvents()
  } else if (phase === 'standby') {
    await countStandbyForks()
  } else if (phase === 'standby-edges') {
    await proveStandbyEdges()
  } else if (phase === 'standby-child') {
    await prepareAsOtherOrca()
  } else if (phase === 'moves') {
    await moveBunToBun()
  } else if (phase === 'tail') {
    await measureTail()
  } else if (phase === 'forks') {
    await countForks()
  } else if (phase === 'who-launchd') {
    await askInTerminal('launchd')
  } else if (phase === 'who-forked') {
    await askInTerminal('forked')
  } else if (phase === 'young') {
    await endYoungDaemons()
  } else if (phase === 'privacy-node') {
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
  } else if (phase === 'crash-kill') {
    await proveOneCrash('SIGKILL')
  } else if (phase === 'crash-segv') {
    await proveOneCrash('SIGSEGV')
  } else if (phase === 'cold-node') {
    await measureColdLaunch('node')
  } else if (phase === 'cold-bun-jit') {
    await measureColdLaunch('bun-jit')
  } else if (phase === 'registered') {
    await watchRegistrations()
  } else if (phase === 'air') {
    await measureLight()
  } else if (phase === 'light') {
    await lifecycle()
  } else if (phase === 'trust') {
    await proveTrust()
  } else if (phase === 'delivery') {
    await proveDelivery()
  } else if (phase === 'memory') {
    await explainMemory()
  } else if (phase === 'performance') {
    await measurePerformance()
  } else {
    await withSteps('lifecycle', lifecycle)
    await withSteps('exits', () => proveFailOpen('exits'))
    await withSteps('hangs', () => proveFailOpen('hangs'))
    await measure()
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
