// A JIT binary that fails once must stay off for that app version, through the real switch and breaker.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareStagedBunAotHelpers } from '../../../../src/main/runtime/bun-aot-staged-rollout'
import {
  resolveDaemonJitRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import {
  freshProfile,
  jitPath,
  launch,
  plantBrokenBunCopy,
  profile,
  proveIdentity,
  report,
  resourcesPath,
  stop
} from './launchd-proof-app'
import { check } from './macos-process-inspection'

/** What the app does at startup, with a policy cached in this profile only. */
async function startApp(): Promise<void> {
  writeFileSync(
    join(profile.userData, 'bun-aot-staged-helpers-policy-stable.json'),
    JSON.stringify({ revision: 1_000, helpers: { 'macos-daemon-v2': { rolloutPercent: 0 } } })
  )
  setInstalledBunAotRuntimePath(join(resourcesPath, 'runtime', 'bun-aot', 'orca-runtime'))
  await prepareStagedBunAotHelpers({
    userDataPath: profile.userData,
    appVersion: profile.version,
    resourcesPath,
    isPackaged: true,
    enrollment: 'opt_in',
    bucket: null,
    isOptedOut: () => false
  })
}

const isJitOn = (): boolean => resolveDaemonJitRuntimePath() === jitPath

/** `planted` has passed its self-check but hangs under launchd; the others fail that check. */
export async function proveOneStrike(kind: 'exits' | 'hangs' | 'planted'): Promise<void> {
  freshProfile(`strike-${kind}`)
  await startApp()
  check(isJitOn(), 'the switch selects the JIT daemon')
  if (kind === 'planted') {
    plantBrokenBunCopy('hangs')
  }
  const first = await launch()
  await proveIdentity(first.session, 'node')
  check(kind === 'planted' || isJitOn(), 'the terminal is served before the JIT binary is tried')
  console.log(`[strike] Node answered in ${first.readyMs} ms (${kind})`)
  const answeredAt = performance.now()
  while (isJitOn() && performance.now() - answeredAt < 90_000) {
    await delay(250)
  }
  check(!isJitOn(), 'one failure turns the JIT daemon off')
  const offAfterMs = Math.round(performance.now() - answeredAt)
  await stop(first.session)
  await startApp()
  check(!isJitOn(), 'it stays off after a restart of the same version')
  const second = await launch()
  await proveIdentity(second.session, 'node')
  check(second.readyMs < 5_000, `the next launch does not wait for it (${second.readyMs} ms)`)
  await stop(second.session)
  profile.version = '1.0.1'
  await startApp()
  check(isJitOn(), 'the next app version tries it again')
  report[`strike-${kind}`] = { firstMs: first.readyMs, offAfterMs, secondMs: second.readyMs }
}
