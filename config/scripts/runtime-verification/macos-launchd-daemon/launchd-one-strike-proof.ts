// A JIT binary that fails once must stay off for that app version, through the real switch, download and breaker.
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hasBunAotDisabledAfterFailureMarker } from '../../../../src/main/bun-runtime/bun-aot-runtime-boot'
import {
  daemonJitSelection,
  prepareStagedBunAotHelpers
} from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import {
  prestageDaemonJitRuntime,
  startDaemonJitDelivery
} from '../../../../src/main/bun-runtime/daemon-jit-delivery'
import {
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-retirement'
import {
  resolveDaemonJitRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import {
  fetchJitHelper,
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  NEXT_VERSION,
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

/** What the app does at startup, with a policy cached in this profile only. */
export async function startApp(version: string): Promise<void> {
  quitApp()
  profile.version = version
  // An adhoc version reads the policy of the `next` channel.
  for (const channel of ['stable', 'next']) {
    writeFileSync(
      join(profile.userData, `bun-aot-staged-helpers-policy-${channel}.json`),
      JSON.stringify({ revision: 1_000, helpers: { 'macos-daemon-v4': { rolloutPercent: 0 } } })
    )
  }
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
    await prestageDaemonJitRuntime(JIT_VERSION)
    check(
      await hasBunAotDisabledAfterFailureMarker(profile.userData, JIT_VERSION, 'macos-daemon-v4'),
      `a helper that ${kind} in its self-check is refused before the update`
    )
  }
  const refusedAfterMs = Math.round(performance.now() - askedAt)
  await stop(before.session)
  await startApp(JIT_VERSION)
  check(
    Boolean(resolveDaemonJitRuntimePath()) === (kind === 'planted'),
    'only the planted helper is still trusted after the update'
  )
  const first = await launch()
  await proveIdentity(first.session, 'node')
  console.log(`[strike] ${kind}: Node answered in ${first.readyMs} ms after the update`)
  for (let i = 0; i < 40 && daemonJitSelection() === 'on'; i++) {
    await delay(250)
  }
  check(daemonJitSelection() === 'failed', 'one failure turns the JIT daemon off')
  await stop(first.session)
  await startApp(JIT_VERSION)
  check(daemonJitSelection() === 'failed', 'it stays off after a restart of the same version')
  const second = await launch()
  await proveIdentity(second.session, 'node')
  await stop(second.session)
  await startApp(NEXT_VERSION)
  check(daemonJitSelection() === 'on', 'the next app version tries it again')
  quitApp()
  report[`strike-${kind}`] = { refusedAfterMs, firstMs: first.readyMs, secondMs: second.readyMs }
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
  check(
    registeredHelpers().length === 0,
    `no copy stays registered after ${crash}: ${registeredHelpers().join(' ')}`
  )
}
