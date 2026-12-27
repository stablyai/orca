// Runs inside a self-signed Orca.app stand-in and drives the real launcher; see run-launchd-daemon-proof.mjs.
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { claimReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { START_TIME_TOLERANCE_MS } from '../../../../src/main/daemon/endpoint/identity/daemon-process-start-time'
import { spawnProvider } from './launchd-daemon-session'
import { explainMemory, measurePerformance } from './launchd-performance-proof'
import { proveDelivery, proveTrust } from './launchd-jit-delivery-proof'
import { proveOneCrash, proveOneStrike } from './launchd-one-strike-proof'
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

/** SCRATCH: how often a daemon that was asked to stop stays alive, and where it hangs. */
async function repeatExits(): Promise<void> {
  const arms = [
    { runtime: 'bun-jit', by: 'SIGTERM', settleMs: 0, record: true },
    { runtime: 'bun-jit', by: 'SIGTERM', settleMs: 0, record: false },
    { runtime: 'bun-jit', by: 'rpc', settleMs: 0, record: true },
    { runtime: 'bun-jit', by: 'rpc', settleMs: 0, record: false },
    { runtime: 'bun-jit', by: 'SIGTERM', settleMs: 2500, record: true },
    { runtime: 'bun-jit', by: 'SIGTERM', settleMs: 2500, record: false },
    { runtime: 'node', by: 'SIGTERM', settleMs: 0, record: true }
  ] as const
  const rows = arms.map((arm) => ({ ...arm, done: 0, ms: [] as number[], hung: 0 }))
  freshProfile('exit-repeat')
  await prepareCopy('bun-jit')
  await prepareCopy('node')
  const flag = join(getDaemonRuntimeDir(), 'scratch-no-run-record')
  let samples = 0
  const endAt = performance.now() + 45 * 60_000
  for (let i = 0; i < 100 && performance.now() < endAt; i++) {
    for (const row of rows) {
      if (row.settleMs > 0 && i >= 50) {
        continue
      }
      selectRuntime(row.runtime)
      mkdirSync(getDaemonRuntimeDir(), { recursive: true })
      rmSync(flag, { force: true })
      if (!row.record) {
        writeFileSync(flag, '')
      }
      const { session } = await launch()
      const { pid } = session
      const real = runtimeOf(pid)
      if (real !== row.runtime) {
        throw new Error(`wanted ${row.runtime}, got ${real}`)
      }
      await delay(row.settleMs)
      const askedAt = performance.now()
      if (row.by === 'rpc') {
        await session.client.request('shutdown', { killSessions: true }).catch(() => {})
      } else {
        process.kill(pid, 'SIGTERM')
      }
      session.release()
      while (isAlive(pid) && performance.now() - askedAt < 8_000) {
        await delay(20)
      }
      row.done++
      row.ms.push(Math.round(performance.now() - askedAt))
      if (isAlive(pid)) {
        row.hung++
        console.log(`[exit] HUNG ${JSON.stringify({ i, ...row, ms: undefined, pid })}`)
        spawnSync('/bin/ps', ['-o', 'pid,ppid,stat,wchan,etime,command', '-p', String(pid)], {
          stdio: 'inherit'
        })
        if (samples++ < 4) {
          const out = spawnSync('sudo', ['/usr/bin/sample', String(pid), '2'], { encoding: 'utf8' })
          console.log(out.stdout.slice(0, 14_000), out.stderr)
        }
        process.kill(pid, 'SIGKILL')
        for (let k = 0; k < 50 && isAlive(pid); k++) {
          await delay(100)
        }
        console.log(`[exit] alive after SIGKILL: ${isAlive(pid)}`)
      }
    }
  }
  for (const row of rows) {
    const sorted = row.ms.toSorted((a, b) => a - b)
    console.log(
      `[exit] ${row.runtime} ${row.by} settle=${row.settleMs} record=${row.record}: hung ${row.hung} of ${row.done}, median ${sorted[sorted.length >> 1]} ms, max ${sorted.at(-1)} ms`
    )
  }
  report.exits = rows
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
  } else if (phase === 'crash-kill') {
    await proveOneCrash('SIGKILL')
  } else if (phase === 'crash-segv') {
    await proveOneCrash('SIGSEGV')
  } else if (phase === 'exit-repeat') {
    await repeatExits()
  } else if (phase === 'cold-node') {
    await measureColdLaunch('node')
  } else if (phase === 'cold-bun-jit') {
    await measureColdLaunch('bun-jit')
  } else if (phase === 'trust') {
    await proveTrust()
  } else if (phase === 'delivery') {
    await proveDelivery()
  } else if (phase === 'memory') {
    await explainMemory()
  } else if (phase === 'performance') {
    await measurePerformance()
  } else {
    await lifecycle()
    await proveFailOpen('exits')
    await proveFailOpen('hangs')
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
