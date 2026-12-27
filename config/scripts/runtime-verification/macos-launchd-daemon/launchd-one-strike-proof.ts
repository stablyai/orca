// A JIT binary that fails once must stay off for that app version, through the real switch, download and breaker.
import { writeFileSync } from 'node:fs'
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
  resolveDaemonJitRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import {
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
import { check } from './macos-process-inspection'

/** What the app does at startup, with a policy cached in this profile only. */
export async function startApp(version: string): Promise<void> {
  quitApp()
  profile.version = version
  writeFileSync(
    join(profile.userData, 'bun-aot-staged-helpers-policy-stable.json'),
    JSON.stringify({ revision: 1_000, helpers: { 'macos-daemon-v3': { rolloutPercent: 0 } } })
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
      await hasBunAotDisabledAfterFailureMarker(profile.userData, JIT_VERSION, 'macos-daemon-v3'),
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
  await startApp('1.4.325')
  check(daemonJitSelection() === 'on', 'the next app version tries it again')
  quitApp()
  report[`strike-${kind}`] = { refusedAfterMs, firstMs: first.readyMs, secondMs: second.readyMs }
}
