// A JIT binary that fails once, gives no answer at two app starts, or runs out of time in its check at three, must
// stay off for that app version, through the real switch, download and breaker.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hasBunAotDisabledAfterFailureMarker } from '../../../../src/main/bun-runtime/bun-aot-runtime-boot'
import {
  setBunAotRuntimeHealthSink,
  type BunAotRuntimeHealthPayload
} from '../../../../src/main/bun-runtime/bun-aot-runtime-health'
import { hasUnprovenStart } from '../../../../src/main/bun-runtime/bun-aot-slow-start'
import {
  daemonJitSelection,
  prepareStagedBunAotHelpers
} from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import {
  prestageDaemonJitRuntime,
  startDaemonJitDelivery
} from '../../../../src/main/bun-runtime/daemon-jit-delivery'
import {
  keptDownloadIn,
  MAX_UNFINISHED_CHECKS
} from '../../../../src/main/bun-runtime/daemon-jit-unfinished-check'
import { getMainHttpClient, setMainHttpClient } from '../../../../src/main/network/http-client'
import {
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-retirement'
import { findReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { keptMacDaemonJitFolder } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-install'
import { readBunDaemonRuns } from '../../../../src/main/daemon/launch/bun-daemon-run-record'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import {
  DAEMON_JIT_HELPERS,
  resolveDaemonJitRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import {
  fetchJitHelper,
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  launch,
  plantBrokenJitCopy,
  profile,
  proveIdentity,
  publishAsset,
  quitApp,
  report,
  resourcesPath,
  stop
} from './launchd-proof-app'
import { check, isAlive, registeredHelpers } from './macos-process-inspection'

const MAC_DAEMON_SWITCH = DAEMON_JIT_HELPERS.darwin!

/** What the app does at startup, with a policy cached in this profile only. */
export async function startApp(version: string): Promise<void> {
  quitApp()
  profile.version = version
  writeFileSync(
    join(profile.userData, 'bun-aot-staged-helpers-policy-stable.json'),
    JSON.stringify({ revision: 1_000, helpers: { [MAC_DAEMON_SWITCH]: { rolloutPercent: 0 } } })
  )
  setInstalledBunAotRuntimePath(join(resourcesPath, 'runtime', 'bun-aot', 'orca-runtime'))
  await prepareStagedBunAotHelpers({
    userDataPath: profile.userData,
    appVersion: version,
    resourcesPath,
    isPackaged: true,
    enrollment: 'opt_in',
    bucket: null,
    isOptedOut: () => false
  })
  startDaemonJitDelivery()
}

const isRefused = (): Promise<boolean> =>
  hasBunAotDisabledAfterFailureMarker(profile.userData, JIT_VERSION, MAC_DAEMON_SWITCH)

/** Real release addresses, which name the version, answered by the stand-in's one file; returns them as asked. */
function recordReleaseRequests(): { asked: string[]; restore: () => void } {
  const standIn = process.env.ORCA_DAEMON_JIT_RUNTIME_URL!
  const client = getMainHttpClient()
  const asked: string[] = []
  delete process.env.ORCA_DAEMON_JIT_RUNTIME_URL
  setMainHttpClient({
    ...client,
    fetch: (url, init) => {
      const [, path] = url.split('/releases/download/')
      if (!path) {
        return client.fetch(url, init)
      }
      asked.push(path)
      return client.fetch(`${standIn}${url.endsWith('.sha256') ? '.sha256' : ''}`, init)
    }
  })
  return {
    asked,
    restore: () => {
      process.env.ORCA_DAEMON_JIT_RUNTIME_URL = standIn
      setMainHttpClient(client)
    }
  }
}

/** Each app start checks a slow helper once, without fetching it again; the last one gives it up. */
async function proveThreeSlowChecks(): Promise<void> {
  const kept = keptDownloadIn(
    keptMacDaemonJitFolder(getMacDaemonBundleRoot(profile.userData)),
    JIT_VERSION
  )
  const checks = (): number =>
    existsSync(kept.checksPath) ? Number(readFileSync(kept.checksPath, 'utf8')) : 0
  const { asked, restore } = recordReleaseRequests()
  const realSetTimeout = globalThis.setTimeout
  // A repeated check waits ten minutes; only that wait is skipped.
  globalThis.setTimeout = Object.assign(
    (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      realSetTimeout(run, ms === 600_000 ? 0 : ms, ...args),
    realSetTimeout
  )
  try {
    await prestageDaemonJitRuntime(JIT_VERSION)
    for (let done = 1; done < MAX_UNFINISHED_CHECKS; done++) {
      check(checks() === done && !(await isRefused()), `slow check ${done} does not refuse it`)
      check(existsSync(kept.packedPath), 'its download is kept')
      await startApp(INSTALLED_VERSION)
      await prestageDaemonJitRuntime(JIT_VERSION)
      for (let i = 0; i < 1_200 && checks() <= done && !(await isRefused()); i++) {
        await delay(250)
      }
    }
    console.log(`[strike] asked for ${asked.join(', ')}`)
    const file = `v${JIT_VERSION}/orca-daemon-runtime-darwin-${process.arch}.zst`
    check(
      asked.filter((path) => path.startsWith(`v${JIT_VERSION}/`)).join() ===
        `${file}.sha256,${file}`,
      'its checksum and its file were each asked for once'
    )
    for (let i = 0; i < 40 && existsSync(kept.packedPath); i++) {
      await delay(250)
    }
    check(!existsSync(kept.packedPath), 'the last slow check deletes the download')
  } finally {
    globalThis.setTimeout = realSetTimeout
    restore()
  }
}

/** `planted` broke after its self-check, so it hangs under launchd; the others fail that check. */
export async function proveOneStrike(kind: 'exits' | 'hangs' | 'planted'): Promise<void> {
  freshProfile(`strike-${kind}`)
  await publishAsset(`broken-${kind}`)
  await startApp(INSTALLED_VERSION)
  const before = await launch()
  await proveIdentity(before.session, 'node')
  const askedAt = performance.now()
  if (kind === 'planted') {
    profile.version = JIT_VERSION
    await plantBrokenJitCopy('hangs')
  } else {
    await (kind === 'hangs' ? proveThreeSlowChecks() : prestageDaemonJitRuntime(JIT_VERSION))
    check(await isRefused(), `a helper that ${kind} in its self-check is refused before the update`)
  }
  const refusedAfterMs = Math.round(performance.now() - askedAt)
  await stop(before.session)
  await startApp(JIT_VERSION)
  check(
    Boolean(resolveDaemonJitRuntimePath()) === (kind === 'planted'),
    'only the planted helper is still trusted after the update'
  )
  if (kind === 'planted') {
    const missed = await launch()
    await proveIdentity(missed.session, 'node')
    check(daemonJitSelection() === 'on', 'one start without an answer does not turn it off')
    check(!resolveDaemonJitRuntimePath(), 'this session stays on Node')
    await stop(missed.session)
    await startApp(JIT_VERSION)
    check(resolveDaemonJitRuntimePath(), 'the next app start still has the same helper to try')
  }
  const first = await launch()
  await proveIdentity(first.session, 'node')
  console.log(`[strike] ${kind}: Node answered in ${first.readyMs} ms after the update`)
  for (let i = 0; i < 40 && daemonJitSelection() === 'on'; i++) {
    await delay(250)
  }
  check(daemonJitSelection() === 'failed', 'the JIT daemon is off')
  await stop(first.session)
  await startApp(JIT_VERSION)
  check(daemonJitSelection() === 'failed', 'it stays off after a restart of the same version')
  const second = await launch()
  await proveIdentity(second.session, 'node')
  await stop(second.session)
  await startApp('1.0.2')
  check(daemonJitSelection() === 'on', 'the next app version tries it again')
  quitApp()
  report[`strike-${kind}`] = { refusedAfterMs, firstMs: first.readyMs, secondMs: second.readyMs }
}

/** Plays a busy app: it does nothing between launchd's answer and Bun's run file, then Bun is stopped before it is asked. */
function freezeBunBeforeItIsAsked(copy: string): () => number {
  let pid = 0
  let sawJob = false
  const runFile = (): string | undefined =>
    readdirSync(getDaemonRuntimeDir()).find((name) => /^bun-daemon-run-.*\.json$/.test(name))
  const timer = setInterval(() => {
    const hasJob = readdirSync(copy).some((name) => /^launch-.*\.plist$/.test(name))
    if (hasJob || !sawJob) {
      sawJob ||= hasJob
      return
    }
    clearInterval(timer)
    const giveUpAt = Date.now() + 8_000
    while (!runFile() && Date.now() < giveUpAt) {
      // Blocks this thread, and so the launcher, on purpose.
    }
    const name = runFile()
    if (name) {
      pid = Number(JSON.parse(readFileSync(join(getDaemonRuntimeDir(), name), 'utf8')).pid)
      process.kill(pid, 'SIGSTOP')
    }
  }, 1)
  return () => {
    clearInterval(timer)
    return pid
  }
}

/** A Bun daemon that serves too late to be asked is killed by the app, which is no crash. */
export async function proveKilledStart(): Promise<void> {
  const rows: BunAotRuntimeHealthPayload[] = []
  setBunAotRuntimeHealthSink({ isEnabled: () => true, track: (row) => Boolean(rows.push(row)) })
  const isMarked = (): Promise<boolean> =>
    hasUnprovenStart(profile.userData, JIT_VERSION, MAC_DAEMON_SWITCH)
  freshProfile('killed-start')
  await fetchJitHelper('good')
  await startApp(JIT_VERSION)
  const copy = await findReadyMacDaemonJitCopy(
    getMacDaemonBundleRoot(profile.userData),
    JIT_VERSION
  )
  check(copy, 'the Bun copy is ready')
  const frozenPid = freezeBunBeforeItIsAsked(copy)
  const missed = await launch()
  const pid = frozenPid()
  check(pid > 0, `Bun ${pid} was stopped after it wrote its run file`)
  check(!isAlive(pid), 'the app killed it')
  await proveIdentity(missed.session, 'node')
  const left = (await readBunDaemonRuns(getDaemonRuntimeDir())).filter((run) => run.pid === pid)
  console.log(`[killed] run files left: ${left.length}, rows: ${JSON.stringify(rows)}`)
  check(await isMarked(), 'the start without an answer is remembered')
  await stop(missed.session)
  await startApp(JIT_VERSION)
  const next = await launch()
  console.log(`[killed] after the restart: ${daemonJitSelection()}, rows: ${JSON.stringify(rows)}`)
  await proveIdentity(next.session, 'bun-jit')
  check(daemonJitSelection() === 'on', 'the kill is not counted as a crash')
  for (let i = 0; i < 40 && !rows.some((row) => row.after_slow_start); i++) {
    await delay(100)
  }
  check(
    rows.some((row) => row.after_slow_start),
    'the good start is reported as one after a slow start'
  )
  check(!(await isMarked()), 'the good start clears what was remembered')
  check(left.length === 0, 'the killed daemon left no run file')
  await stop(next.session)
  quitApp()
  report['killed-start'] = { missedMs: missed.readyMs, nextMs: next.readyMs, rows }
}

/** One crash of a daemon that had started well counts, also while no app runs; a requested stop does not. */
export async function proveOneCrash(crash: 'SIGKILL' | 'SIGSEGV'): Promise<void> {
  freshProfile(`crash-${crash.toLowerCase()}`)
  await fetchJitHelper('good')
  const end = async (signal: 'SIGTERM' | typeof crash): Promise<void> => {
    const { session } = await launch()
    await proveIdentity(session, 'bun-jit')
    // A released session no longer knows it.
    const { pid } = session
    process.kill(pid, signal)
    session.release()
    for (let i = 0; i < 100 && isAlive(pid); i++) {
      await delay(100)
    }
    check(!isAlive(pid), `the daemon ends on ${signal}`)
    await startApp(JIT_VERSION)
  }
  await startApp(JIT_VERSION)
  const planned = await launch()
  await proveIdentity(planned.session, 'bun-jit')
  await stop(planned.session)
  await end('SIGTERM')
  await end(crash)
  for (const when of ['after the crash', 'after another app start']) {
    const next = await launch()
    await proveIdentity(next.session, 'node')
    check(daemonJitSelection() === 'failed', `the Bun daemon is off ${when}`)
    await stop(next.session)
    await startApp(JIT_VERSION)
  }
  quitApp()
  // macOS registers a helper while it handles its crash, which would leave this copy known to every later check.
  const root = getMacDaemonBundleRoot(profile.userData)
  const copies = (): string[] =>
    readdirSync(root).filter((name) => name.startsWith('terminal-host-'))
  for (const name of copies()) {
    // The app that launched a copy keeps it until that app ends.
    releaseMacDaemonCopy(join(root, name))
    await retireUnusedMacDaemonCopy(join(root, name))
  }
  check(copies().length === 0, 'the copies of this profile are deleted')
  check(registeredHelpers().length === 0, `no copy stays registered after ${crash}`)
}
