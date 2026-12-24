import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  evaluateBunAotStagedHelper,
  parseBunAotStagedHelperPolicy,
  type BunAotRolloutEnrollment,
  type BunAotStagedHelper,
  type BunAotStagedHelperPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import {
  getInstalledBunAotRuntimePath,
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  setStagedBunAotHelperResolver
} from '../../shared/runtime/desktop-bun-aot-runtime'
import { MAIN_RELEASE_REPO } from '../../shared/updater/release-channel'
import { getMainHttpClient } from '../network/http-client'
import {
  readCachedReleaseAssetPolicyAsync,
  ReleaseAssetPolicyLiveUpdater,
  type ReleaseAssetPolicySpec
} from '../remote-policies/release-asset-policy-live-update'
import { BunAotCircuitBreaker } from './bun-aot-circuit-breaker'
import { getActiveBunAotRolloutPolicy } from './bun-aot-rollout-policy-live-update'
import {
  clearBunAotDisabledAfterFailureMarker,
  hasBunAotDisabledAfterFailureMarker,
  trackBunAotRuntimeAutoDisabled,
  writeBunAotDisabledAfterFailureMarker
} from './bun-aot-runtime-boot'
import { resolveAvailableBunAotBinary } from './bun-aot-runtime-download'
import {
  setBunAotHelperSwitch,
  setBunAotStagedRoleHealth,
  type BunAotHealthRole
} from './bun-aot-runtime-health'

// A file of its own: apps up to 1.4.320 reject v2 outright if it gains a key they do not know.
const STAGED_HELPER_POLICY_SPEC: ReleaseAssetPolicySpec<BunAotStagedHelperPolicy> = {
  name: 'bun-aot-staged-helpers-policy',
  assetUrl: (channel) =>
    `https://raw.githubusercontent.com/${MAIN_RELEASE_REPO}/main/config/bun-aot-policy/staged-helpers/${channel}.json`,
  maxBytes: BUN_AOT_POLICY_MAX_BYTES,
  parse: parseBunAotStagedHelperPolicy
}

/** Without a role, the helper's failures stay with the shared breaker. */
type StagedRole = { helper: BunAotStagedHelper; role?: BunAotHealthRole }

const MACOS_STAGED_ROLES: readonly StagedRole[] = [
  { helper: 'macos-daemon', role: 'daemon' },
  { helper: 'macos-computer-sidecar', role: 'sidecar' }
]

// The provider relay shares the daemon's role here and stays on the shared rollout and breaker.
const TERMINAL_DAEMON_STAGED_ROLES: readonly StagedRole[] = [{ helper: 'terminal-daemon' }]

const breakers = new Map<BunAotStagedHelper, BunAotCircuitBreaker>()
let activePolicy: BunAotStagedHelperPolicy | null = null
let reportTrip: typeof trackBunAotRuntimeAutoDisabled | null = null
const unreportedTrips: { reason: string; enrollment: BunAotRolloutEnrollment }[] = []

function stagedRolesForPlatform(): readonly StagedRole[] {
  return process.platform === 'darwin' ? MACOS_STAGED_ROLES : TERMINAL_DAEMON_STAGED_ROLES
}

function adoptPolicy(policy: BunAotStagedHelperPolicy | null): void {
  if (policy && (!activePolicy || policy.revision > activePolicy.revision)) {
    activePolicy = policy
  }
}

/** Runs before any helper launches, for installs the shared rollout already admits. */
export async function prepareStagedBunAotHelpers(options: {
  userDataPath: string
  appVersion: string
  resourcesPath: string | undefined
  isPackaged: boolean
  enrollment: 'opt_in' | 'rollout'
  bucket: number | null
  isOptedOut: () => boolean
}): Promise<void> {
  const { userDataPath, appVersion, enrollment } = options
  const roles = stagedRolesForPlatform()
  if (process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return
  }
  // Another helper's failure leaves no installed path, but must not stop these.
  const binaryPath =
    getInstalledBunAotRuntimePath() ?? (await resolveAvailableBunAotBinary(options))?.path
  if (!binaryPath) {
    return
  }
  const [cachedPolicy] = await Promise.all([
    options.isPackaged
      ? readCachedReleaseAssetPolicyAsync(STAGED_HELPER_POLICY_SPEC, userDataPath, appVersion)
      : null,
    ...roles.map(async ({ helper, role }) => {
      const breaker = new BunAotCircuitBreaker({
        tripped: await hasBunAotDisabledAfterFailureMarker(userDataPath, appVersion, helper)
      })
      breakers.set(helper, breaker)
      if (!role) {
        return
      }
      setBunAotStagedRoleHealth(role, {
        enrollment,
        onReady: () => breaker.recordSuccess(role),
        onFallback: (fallbackReason) => {
          const { tripped, reason } = breaker.recordFailure(role, fallbackReason)
          if (!tripped) {
            return
          }
          void writeBunAotDisabledAfterFailureMarker(userDataPath, appVersion, reason, helper)
          if (reportTrip) {
            reportTrip(reason, enrollment)
          } else {
            unreportedTrips.push({ reason, enrollment })
          }
        }
      })
    })
  ])
  adoptPolicy(cachedPolicy)
  setStagedBunAotHelperResolver((helper) => {
    const breaker = breakers.get(helper)
    if (!breaker) {
      return null
    }
    const role = helper === 'macos-computer-sidecar' ? 'sidecar' : 'daemon'
    if (breaker.isTripped()) {
      setBunAotHelperSwitch(role, 'breaker')
      return null
    }
    if (getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true) {
      setBunAotHelperSwitch(role, 'all_killed')
      return null
    }
    const optOut = options.isOptedOut()
    const decision = evaluateBunAotStagedHelper({
      helper,
      optIn: enrollment === 'opt_in',
      optOut,
      bucket: options.bucket,
      policy: activePolicy
    })
    setBunAotHelperSwitch(
      role,
      decision.enabled
        ? 'on'
        : decision.killSwitched
          ? 'killed'
          : optOut
            ? 'opted_out'
            : 'not_in_rollout'
    )
    return decision.enabled ? binaryPath : null
  })
}

/** Trips can precede telemetry startup, so they wait for this. */
export function reportStagedBunAotHelperTrips(): void {
  reportTrip = trackBunAotRuntimeAutoDisabled
  for (const { reason, enrollment } of unreportedTrips.splice(0)) {
    reportTrip(reason, enrollment)
  }
}

export async function clearStagedBunAotHelperFailures(
  userDataPath: string,
  appVersion: string
): Promise<void> {
  await Promise.all(
    stagedRolesForPlatform().map(({ helper }) => {
      breakers.get(helper)?.reset()
      return clearBunAotDisabledAfterFailureMarker(userDataPath, appVersion, helper)
    })
  )
}

export function startStagedBunAotHelperPolicyLiveUpdates(): void {
  const environment = getAppEnvironment()
  const updater = new ReleaseAssetPolicyLiveUpdater(STAGED_HELPER_POLICY_SPEC, {
    userDataPath: environment.getPath('userData'),
    appVersion: environment.getVersion(),
    isPackaged: environment.isPackaged(),
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    onFetched: adoptPolicy
  })
  void updater.start()
  environment.onWillQuit(() => updater.stop())
}
