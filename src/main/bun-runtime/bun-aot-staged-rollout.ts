import type { DaemonAdoptedAppVersionMatch } from '#shared/telemetry/daemon-adoption-telemetry'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  evaluateBunAotStagedHelper,
  parseBunAotStagedHelperPolicy,
  type BunAotStagedHelper,
  type BunAotStagedHelperPolicy
} from '#shared/runtime/bun-aot-rollout-policy'
import {
  DAEMON_JIT_HELPERS,
  getInstalledBunAotRuntimePath,
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  setStagedBunAotHelperResolver
} from '#shared/runtime/desktop-bun-aot-runtime'
import { MAIN_RELEASE_REPO } from '#shared/updater/release-channel'
import { cloudSessionFetch } from '../network/main-session-fetch'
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
import { clearUnprovenStart, hasUnprovenStart, recordUnprovenStart } from './bun-aot-slow-start'
import { findReadyDaemonJitRuntime } from './daemon-jit-store'
import { resolveAvailableBunAotBinary } from './bun-aot-runtime-download'
import {
  setBunAotHelperSwitch,
  setBunAotStagedRoleHealth,
  setBunDaemonFailureHandler,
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
let daemonJitPath: string | null = null
let selectDaemonJit: (() => DaemonJitSelection) | null = null
let hasJustOptedIn = false
/** Bun missed a daemon start in this session; the next app start may try it again. */
let isDaemonJitHeld = false
let isDaemonJitUnproven = false
let onPolicyFetched: (() => void) | null = null
let activePolicy: BunAotStagedHelperPolicy | null = null
let onPolicyAdopted: (() => void) | null = null
let reportTrip: typeof trackBunAotRuntimeAutoDisabled | null = null
const unreportedTrips: Parameters<typeof trackBunAotRuntimeAutoDisabled>[] = []

/** Null in `orca serve`, where the JIT daemon is untested, so it is neither downloaded nor started. */
export function daemonJitHelper(): BunAotStagedHelper | null {
  return process.argv.includes('--serve') ? null : (DAEMON_JIT_HELPERS[process.platform] ?? null)
}

function stagedRolesForPlatform(): readonly StagedRole[] {
  const roles = process.platform === 'darwin' ? MACOS_STAGED_ROLES : TERMINAL_DAEMON_STAGED_ROLES
  const jitDaemon = daemonJitHelper()
  return jitDaemon ? [...roles, { helper: jitDaemon, role: 'jit_daemon' }] : roles
}

function adoptPolicy(policy: BunAotStagedHelperPolicy | null): void {
  if (policy && (!activePolicy || policy.revision > activePolicy.revision)) {
    activePolicy = policy
    onPolicyAdopted?.()
  }
}

export function getActiveStagedHelperPolicy(): BunAotStagedHelperPolicy | null {
  return activePolicy
}

export function onStagedHelperPolicyAdopted(listener: () => void): void {
  onPolicyAdopted = listener
}

export async function loadCachedStagedHelperPolicy(
  userDataPath: string,
  appVersion: string
): Promise<void> {
  adoptPolicy(
    await readCachedReleaseAssetPolicyAsync(STAGED_HELPER_POLICY_SPEC, userDataPath, appVersion)
  )
}

/** `failed` is this app version only; the next one may still use it. */
export type DaemonJitSelection = 'on' | 'failed' | 'off'

/** Whether this install should have the JIT daemon's file, whatever is on disk. */
export function daemonJitSelection(): DaemonJitSelection {
  return process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1'
    ? 'off'
    : (selectDaemonJit?.() ?? 'off')
}

/** The setting was just turned on, so its next restart needs the file even though this one booted without it. */
export async function selectDaemonJitForOptIn(options: {
  userDataPath: string
  appVersion: string
  isPackaged: boolean
  isOptedOut: () => boolean
}): Promise<void> {
  const { userDataPath, appVersion, isOptedOut } = options
  const helper = daemonJitHelper()
  if (!helper || !options.isPackaged) {
    return
  }
  hasJustOptedIn = true
  await loadCachedStagedHelperPolicy(userDataPath, appVersion)
  selectDaemonJit ??= () =>
    getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch !== true &&
    evaluateBunAotStagedHelper({
      helper,
      optIn: true,
      optOut: isOptedOut(),
      bucket: null,
      policy: activePolicy
    }).enabled
      ? 'on'
      : 'off'
}

/** The next daemon start uses it; a running daemon stays as it is. */
export function setInstalledDaemonJitPath(path: string | null): void {
  daemonJitPath = path
}

export function onStagedBunAotPolicyFetched(listener: (() => void) | null): void {
  onPolicyFetched = listener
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
  if (!binaryPath && !options.isPackaged) {
    return
  }
  const [, foundDaemonJit] = await Promise.all([
    options.isPackaged ? loadCachedStagedHelperPolicy(userDataPath, appVersion) : null,
    // On macOS only the signed helper bundle keeps the app's privacy grants; elsewhere `orca-runtime` runs the daemon.
    process.platform === 'darwin' ? findReadyDaemonJitRuntime(userDataPath, appVersion) : null,
    ...roles.map(async ({ helper, role }) => {
      const breaker = new BunAotCircuitBreaker({
        tripped: await hasBunAotDisabledAfterFailureMarker(userDataPath, appVersion, helper),
        // Daemons start about once per session, and a hanging one costs over 20 s before Node starts.
        ...(role === 'jit_daemon' ? { threshold: 1 } : {})
      })
      breakers.set(helper, breaker)
      if (!role) {
        return
      }
      const disable = (
        version: string,
        reason: string,
        match?: DaemonAdoptedAppVersionMatch,
        endedByRestart?: boolean
      ): Promise<void> => {
        if (reportTrip) {
          reportTrip(reason, enrollment, match, endedByRestart)
        } else {
          unreportedTrips.push([reason, enrollment, match, endedByRestart])
        }
        return writeBunAotDisabledAfterFailureMarker(userDataPath, version, reason, helper)
      }
      if (role === 'jit_daemon') {
        isDaemonJitHeld = false
        isDaemonJitUnproven = await hasUnprovenStart(userDataPath, appVersion, helper)
      }
      const recordFailure = async (
        fallbackReason: string,
        match?: DaemonAdoptedAppVersionMatch,
        endedByRestart?: boolean
      ): Promise<void> => {
        const { tripped, reason } = breaker.recordFailure(role, fallbackReason)
        if (tripped) {
          await disable(appVersion, reason, match, endedByRestart)
        }
      }
      setBunAotStagedRoleHealth(role, {
        enrollment,
        onReady: () => {
          breaker.recordSuccess(role)
          if (role !== 'jit_daemon' || !isDaemonJitUnproven) {
            return false
          }
          isDaemonJitUnproven = false
          void clearUnprovenStart(userDataPath, appVersion, helper)
          return true
        },
        onFallback: (fallbackReason, missedStart) => {
          if (role === 'jit_daemon' && missedStart) {
            isDaemonJitHeld = true
            if (missedStart === 'not_started') {
              return 'no'
            }
            if (!isDaemonJitUnproven) {
              isDaemonJitUnproven = true
              void recordUnprovenStart(userDataPath, appVersion, helper)
              return 'first'
            }
          }
          void recordFailure(fallbackReason)
          return breaker.isTripped() ? 'off' : 'first'
        }
      })
      if (role === 'jit_daemon') {
        setBunDaemonFailureHandler(async (reason, launchedBy, endedByRestart) => {
          const version = launchedBy ?? appVersion
          const isThisVersion = version === appVersion
          const isSaved = () => hasBunAotDisabledAfterFailureMarker(userDataPath, version, helper)
          if (isThisVersion) {
            await recordFailure(reason, launchedBy ? 'same' : 'unknown', endedByRestart)
          } else if (!(await isSaved())) {
            // A daemon can outlive an update, and the newer version may hold the fix.
            await disable(version, `${role}_${reason}`, 'different', endedByRestart)
          }
          return { saved: await isSaved(), isThisVersion }
        })
      }
    })
  ])
  daemonJitPath = foundDaemonJit
  const isAllKilled = (): boolean =>
    getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true
  const jitHelper = daemonJitHelper()
  const decide = (helper: BunAotStagedHelper) =>
    evaluateBunAotStagedHelper({
      helper,
      optIn: enrollment === 'opt_in' || (hasJustOptedIn && helper === jitHelper),
      optOut: options.isOptedOut(),
      bucket: options.bucket,
      policy: activePolicy
    })
  selectDaemonJit = () => {
    if (!jitHelper || isAllKilled() || !decide(jitHelper).enabled) {
      return 'off'
    }
    return breakers.get(jitHelper)?.isTripped() ? 'failed' : 'on'
  }
  setStagedBunAotHelperResolver((helper) => {
    const breaker = breakers.get(helper)
    if (!breaker) {
      return null
    }
    const role = roles.find((staged) => staged.helper === helper)?.role ?? 'daemon'
    if (breaker.isTripped()) {
      setBunAotHelperSwitch(role, helper, 'breaker')
      return null
    }
    if (isDaemonJitHeld && helper === jitHelper) {
      setBunAotHelperSwitch(role, helper, 'slow_start')
      return null
    }
    if (isAllKilled()) {
      setBunAotHelperSwitch(role, helper, 'all_killed')
      return null
    }
    const decision = decide(helper)
    const helperPath =
      (process.platform === 'darwin' && helper === jitHelper ? daemonJitPath : binaryPath) ?? null
    setBunAotHelperSwitch(
      role,
      helper,
      decision.enabled
        ? helperPath
          ? 'on'
          : 'no_binary'
        : decision.killSwitched
          ? 'killed'
          : options.isOptedOut()
            ? 'opted_out'
            : 'not_in_rollout'
    )
    return decision.enabled ? helperPath : null
  })
}

/** Trips can precede telemetry startup, so they wait for this. */
export function reportStagedBunAotHelperTrips(): void {
  reportTrip = trackBunAotRuntimeAutoDisabled
  for (const trip of unreportedTrips.splice(0)) {
    reportTrip(...trip)
  }
}

export async function clearStagedBunAotHelperFailures(
  userDataPath: string,
  appVersion: string
): Promise<void> {
  isDaemonJitHeld = false
  isDaemonJitUnproven = false
  await Promise.all(
    stagedRolesForPlatform().flatMap(({ helper }) => {
      breakers.get(helper)?.reset()
      return [
        clearBunAotDisabledAfterFailureMarker(userDataPath, appVersion, helper),
        clearUnprovenStart(userDataPath, appVersion, helper)
      ]
    })
  )
}

export function startStagedBunAotHelperPolicyLiveUpdates(): void {
  const environment = getAppEnvironment()
  const updater = new ReleaseAssetPolicyLiveUpdater(STAGED_HELPER_POLICY_SPEC, {
    userDataPath: environment.getPath('userData'),
    appVersion: environment.getVersion(),
    isPackaged: environment.isPackaged(),
    fetch: cloudSessionFetch,
    onFetched: (policy) => {
      adoptPolicy(policy)
      onPolicyFetched?.()
    }
  })
  void updater.start()
  environment.onWillQuit(() => updater.stop())
}
