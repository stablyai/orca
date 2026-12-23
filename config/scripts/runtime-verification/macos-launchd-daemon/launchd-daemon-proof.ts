// Runs inside a self-signed Orca.app stand-in and drives the real launcher; see run-launchd-daemon-proof.mjs.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../../../../src/main/daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import {
  setBunAotFallbackObserver,
  setBunAotReadyObserver
} from '../../../../src/main/runtime/bun-aot-runtime-health'
import { setAppEnvironment } from '../../../../src/shared/app-lifecycle/app-environment'
import { setInstalledBunAotRuntimePath } from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import { Session, spawnProvider } from './launchd-daemon-session'
import {
  check,
  codeIdentity,
  commandLine,
  isAlive,
  launchdService,
  memoryMb,
  run,
  runtimeOf,
  uuidOf,
  type Runtime
} from './macos-process-inspection'

const [appPath = '', phase = 'lifecycle', reportPath = ''] = process.argv.slice(2)
const resourcesPath = join(appPath, 'Contents', 'Resources')
const bunAotPath = join(resourcesPath, 'runtime', 'bun-aot', 'orca-runtime')
const report: Record<string, unknown> = {}
const fallbacks: string[] = []
let version = '1.0.0'
let userData = ''

Object.assign(process, {
  resourcesPath,
  type: 'browser',
  getSystemVersion: () => run('/usr/bin/sw_vers', ['-productVersion'])
})
setAppEnvironment({
  getPath: (name) => (name === 'userData' ? userData : homedir()),
  getAppPath: () => join(resourcesPath, 'app.asar'),
  getVersion: () => version,
  isPackaged: () => true,
  onWillQuit: () => {},
  exit: (code) => process.exit(code),
  getAppMetrics: () => []
})
setBunAotFallbackObserver((role, reason) => fallbacks.push(`${role}:${reason}`))
setBunAotReadyObserver((role) => console.log(`[proof] bun aot ready: ${role}`))

function freshProfile(name: string): void {
  userData = join(
    process.env.RUNNER_TEMP ?? '/tmp',
    `orca-proof-${name}-${randomBytes(3).toString('hex')}`
  )
  mkdirSync(userData, { recursive: true, mode: 0o700 })
}

function selectRuntime(runtime: Runtime): void {
  setInstalledBunAotRuntimePath(runtime === 'bun-aot' ? bunAotPath : null)
}

async function launch(): Promise<{ session: Session; readyMs: number }> {
  const dir = getDaemonRuntimeDir()
  const launcher = createOutOfProcessLauncher(dir, { macosLoginSessionWatch: true })
  const startedAt = performance.now()
  const handle = await launcher(
    getDaemonSocketPath(dir),
    getDaemonTokenPath(dir),
    getDaemonPidPath(dir)
  )
  const readyMs = Math.round(performance.now() - startedAt)
  const session = new Session(handle)
  await session.client.ensureConnected()
  return { session, readyMs }
}

async function stop(session: Session): Promise<void> {
  const { pid } = session
  await session.client.request('shutdown', { killSessions: true }).catch(() => {})
  session.release()
  for (let i = 0; i < 100 && isAlive(pid); i++) {
    await delay(100)
  }
  check(!isAlive(pid), `daemon ${pid} exits on shutdown`)
}

async function proveIdentity(session: Session, runtime: Runtime): Promise<void> {
  const { pid } = session
  check(runtimeOf(pid) === runtime, `the launchd daemon runs on ${runtime}`)
  check(getLastMacDaemonForkReason() === null, 'the launch did not fall back to a fork')
  check(launchdService(pid).startsWith('com.stablyai.orca.terminal.'), 'launchd owns the daemon')
  const daemon = codeIdentity(pid)
  const app = codeIdentity(process.pid)
  check(
    daemon.identifier === 'com.stablyai.orca',
    'the live process is signed as com.stablyai.orca'
  )
  check(
    app.requirement && daemon.requirement === app.requirement,
    "it has the app's designated requirement"
  )
  check(
    daemon.executable?.startsWith(getMacDaemonBundleRoot(userData)),
    'it runs from the userData copy'
  )
  check(
    uuidOf(daemon.executable) === uuidOf(app.executable),
    "its executable carries the app's Local Network UUID"
  )
  check(
    session.client.getDaemonIdentity()?.providerSpawn === true,
    'it offers to host chat providers'
  )
  report[`${runtime}Identity`] = {
    ...daemon,
    uuid: uuidOf(daemon.executable),
    command: commandLine(pid)
  }
}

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

  version = '1.0.1'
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
  await spawnProvider(upgraded.session, userData)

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
  version = '1.0.2'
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
    getMacDaemonBundleRoot(userData),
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
  const samples: Record<
    Runtime,
    { firstReadyMs?: number; readyMs: number; footprint: number; rss: number }[]
  > = {
    node: [],
    'bun-aot': []
  }
  freshProfile('measure')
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

/** The daemon itself enumerates a folder only Full Disk Access opens. */
async function tcc(expected: string): Promise<void> {
  for (const runtime of ['node', 'bun-aot'] as const) {
    freshProfile(`tcc-${runtime}`)
    selectRuntime(runtime)
    const { session } = await launch()
    await proveIdentity(session, runtime)
    await session.openShell('tcc')
    for (const name of ['Application Support/com.apple.TCC', 'Safari', 'Mail', 'Messages']) {
      const cwd = join(homedir(), 'Library', name)
      const reply = await session.client.request<{ outcome?: string }>('probeProviderCwd', { cwd })
      const listed = await session.shell('tcc', `ls "${cwd}" 2>&1 | tail -1 | cut -c1-120`)
      report[`tcc-${expected}-${runtime}-${name}`] = { daemon: reply?.outcome, listed }
      console.log(`[proof] tcc ${expected} ${runtime} ${name}: ${reply?.outcome}, ls: ${listed}`)
    }
    await stop(session)
  }
}

async function main(): Promise<void> {
  check(existsSync(bunAotPath), 'the app ships the Bun runtime')
  if (phase === 'lifecycle') {
    await lifecycle()
    await proveFailOpen('exits')
    await proveFailOpen('hangs')
    await measure()
  } else {
    await tcc(phase)
  }
}

main()
  .catch((error: unknown) => {
    console.error(error)
    report.error = String(error)
    const log = join(userData, 'logs')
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
