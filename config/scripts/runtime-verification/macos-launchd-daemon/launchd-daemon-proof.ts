// Runs inside a self-signed Orca.app stand-in and drives the real launcher; see run-launchd-daemon-proof.mjs.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { START_TIME_TOLERANCE_MS } from '../../../../src/main/daemon/endpoint/identity/daemon-process-start-time'
import { spawnProvider } from './launchd-daemon-session'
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
  bunAotPath,
  fallbacks,
  freshProfile,
  launch,
  phase,
  prepareCopy,
  profile,
  proveIdentity,
  report,
  reportPath,
  resourcesPath,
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

  // A policy flip alone must leave the running daemon and its terminal in place.
  selectRuntime('bun-aot')
  const adopted = await launch()
  check(adopted.session.pid === nodePid, 'turning Bun on keeps the running Node daemon')
  adopted.session.release()

  await prepareCopy('bun-aot')
  profile.version = '1.0.1'
  const upgraded = await launch()
  await proveIdentity(upgraded.session, 'bun-aot')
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

  // The kill switch, or a downgrade, returns to Node with the same terminal.
  selectRuntime('node')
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

/** Publishes a broken executable where the Bun copy belongs, so the launcher reuses it. */
async function proveFailOpen(kind: 'exits' | 'hangs'): Promise<void> {
  freshProfile(`failopen-${kind}`)
  fallbacks.length = 0
  selectRuntime('bun-aot')
  const source = join(resourcesPath, 'runtime', 'bun-aot', 'Orca Agents.app')
  const details = execFileSync('/bin/sh', ['-c', `/usr/bin/codesign -dvvv "${source}" 2>&1`], {
    encoding: 'utf8'
  })
  const cdhash = /^CDHash=(.*)$/m.exec(details)?.[1]
  const macos = join(
    getMacDaemonBundleRoot(profile.userData),
    `terminal-host-${cdhash}`,
    'app.noindex/Orca Agents.app/Contents/MacOS'
  )
  mkdirSync(macos, { recursive: true })
  writeFileSync(
    join(macos, 'Orca Agents'),
    kind === 'exits'
      ? '#!/bin/sh\nexit 1\n'
      : '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n',
    { mode: 0o755 }
  )
  writeFileSync(join(macos, 'Orca Agents.libsqlite3.dylib'), '')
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
    'bun-aot': []
  }
  freshProfile('measure')
  await prepareCopy('node')
  await prepareCopy('bun-aot')
  for (let pair = 0; pair < 6; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-aot'] : ['bun-aot', 'node']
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
  const cold: Record<Runtime, { readyMs: number; served: Runtime }[]> = { node: [], 'bun-aot': [] }
  for (let pair = 0; pair < 6; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-aot'] : ['bun-aot', 'node']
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

/** Asks tccd from a terminal, whose responsible process is the daemon. */
async function tcc(expected: string): Promise<void> {
  const query = `osascript -l JavaScript -e 'ObjC.import("ApplicationServices"); $.AXIsProcessTrusted()'`
  for (const runtime of ['node', 'bun-aot'] as const) {
    freshProfile(`tcc-${runtime}`)
    selectRuntime(runtime)
    await prepareCopy(runtime)
    const { session } = await launch()
    await proveIdentity(session, runtime)
    await session.openShell('tcc')
    const trusted = await session.shell('tcc', `${query} 2>&1 | tail -1`)
    report[`tcc-${expected}-${runtime}`] = trusted
    check(
      trusted === String(expected === 'granted'),
      `Accessibility is ${expected} for a terminal on ${runtime} (${trusted})`
    )
    await stop(session)
  }
}

async function proveIntelKeepsNode(): Promise<void> {
  freshProfile('intel')
  selectRuntime('bun-aot')
  const { session } = await launch()
  await proveIdentity(session, 'node')
  check(fallbacks.length === 0, 'Intel never tries Bun')
  await stop(session)
}

async function main(): Promise<void> {
  check(existsSync(bunAotPath), 'the app ships the Bun runtime')
  if (process.arch !== 'arm64') {
    await proveIntelKeepsNode()
  } else if (phase === 'lifecycle') {
    await lifecycle()
    await proveFailOpen('exits')
    await proveFailOpen('hangs')
    await measure()
    await measureColdLaunches()
  } else {
    await tcc(phase)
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
