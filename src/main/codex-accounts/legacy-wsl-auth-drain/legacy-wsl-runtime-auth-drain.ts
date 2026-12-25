import { createHash } from 'node:crypto'
import { posix as pathPosix } from 'node:path'
import { wslCodexRuntimeHomeForGuestHome } from '../../pty/shell-startup/codex-home-wsl-env'
import { WSL_SESSION_BRIDGE_TIMEOUT_MS } from '../../codex/history/bridges/wsl-codex-session-bridge-script'
import {
  runWslStep,
  WslSlowStartWait,
  type SlowWslStartWaiter
} from '../../wsl/execution/wsl-slow-start-wait'
import {
  describeDrainStepFailure,
  inspectNeverStarted,
  inspectPayload,
  parseLegacyRuntimeInspection
} from './legacy-wsl-runtime-auth-inspect-outcome'
import { compareCodexAuthFreshness, codexAuthIsFresher } from '../credentials/codex-auth-identity'
import {
  APPLY_LEGACY_AUTH_SCRIPT,
  INSPECT_LEGACY_AUTH_SCRIPT
} from './legacy-wsl-runtime-auth-drain-scripts'
import { FINALIZE_ABSENT_AUTH_SCRIPT } from './legacy-wsl-runtime-auth-finalize-script'
import {
  LEGACY_HOME_ABSENT_EXIT,
  LEGACY_HOME_STILL_PRESENT_EXIT,
  MARKER_PRESENT_EXIT,
  SOURCE_AUTH_ABSENT_EXIT
} from './legacy-wsl-runtime-auth-drain-exit-codes'
import {
  noteLegacyWslAuthDrainOutcome,
  type LegacyWslAuthDrainOutcome
} from './legacy-wsl-auth-drain-outcomes'

const DRAIN_MARKER_NAME = 'direct-home-auth-drain-v1.json'

export type LegacyWslRuntimeAuthDestination = {
  authContents: string
  linuxHomePath: string
}

type LegacyWslRuntimeAuthDrainOptions = {
  distro: string
  guestHomeLinuxPath: string
  legacyPanePresent: boolean
  /** `slowStart`: WSL was slow, so throw on an unreadable home rather than launch on an older login. */
  resolveDestination: (
    runtimeAuthContents: string,
    slowStart: WslSlowStartWait | undefined
  ) => LegacyWslRuntimeAuthDestination | null | Promise<LegacyWslRuntimeAuthDestination | null>
}

/** Without `slowStartWaiter`, a caller gets a slow WSL start as a failure after the normal limit. */
type DrainStartOptions = { throwOnFailure?: boolean; slowStartWaiter?: SlowWslStartWaiter }

/**
 * wsl.exe failed before the guest ran the inspect, so its crash recovery never started. Recovery is
 * idempotent and reruns on the next drain; until then a launch may use the destination's older auth.
 */
class LegacyWslAuthInspectUnavailableError extends Error {}

const drainQueueByDistro = new Map<string, { task: Promise<void>; wait: WslSlowStartWait }>()
const completedDistroKeys = new Set<string>()
const pendingSessionBridgeRouteByDistro = new Map<string, string>()
const MAX_DRAIN_DISTRO_ENTRIES = 128

function rememberCompletedDistro(key: string): void {
  completedDistroKeys.delete(key)
  completedDistroKeys.add(key)
  while (completedDistroKeys.size > MAX_DRAIN_DISTRO_ENTRIES) {
    const oldest = completedDistroKeys.values().next().value
    if (oldest === undefined) {
      break
    }
    completedDistroKeys.delete(oldest)
  }
}

function rememberPendingRoute(key: string, route: string): void {
  pendingSessionBridgeRouteByDistro.delete(key)
  pendingSessionBridgeRouteByDistro.set(key, route)
  while (pendingSessionBridgeRouteByDistro.size > MAX_DRAIN_DISTRO_ENTRIES) {
    const oldest = pendingSessionBridgeRouteByDistro.keys().next().value
    if (oldest === undefined) {
      break
    }
    pendingSessionBridgeRouteByDistro.delete(oldest)
  }
}

export function startLegacyWslRuntimeAuthDrain(
  options: LegacyWslRuntimeAuthDrainOptions,
  startOptions: DrainStartOptions = {}
): Promise<void> {
  const key = options.distro.trim().toLowerCase()
  if (completedDistroKeys.has(key)) {
    return Promise.resolve()
  }
  // Coalesce callers so polling a pending migration cannot build an unbounded promise chain.
  const inFlight = drainQueueByDistro.get(key)
  if (inFlight?.wait.gaveUp && startOptions.slowStartWaiter) {
    // It is already failing, as when every terminal waiting on it closed; this one needs its own.
    const again = () => startLegacyWslRuntimeAuthDrain(options, startOptions)
    return inFlight.task.then(again, again)
  }
  if (inFlight) {
    return followDrain(inFlight, startOptions)
  }
  const wait = new WslSlowStartWait()
  const task = drainLegacyWslRuntimeAuth(options, wait).then(
    (status) => {
      if (status === 'complete') {
        rememberCompletedDistro(key)
      }
    },
    (error: unknown) => {
      noteLegacyWslAuthDrainOutcome(
        key,
        error instanceof LegacyWslAuthInspectUnavailableError ? 'deferred' : 'failed'
      )
      throw error
    }
  )
  drainQueueByDistro.set(key, { task, wait })
  const clearQueue = (): void => {
    if (drainQueueByDistro.get(key)?.task === task) {
      drainQueueByDistro.delete(key)
    }
  }
  void task.then(clearQueue, clearQueue)
  return followDrain({ task, wait }, startOptions)
}

function followDrain(
  { task, wait }: { task: Promise<void>; wait: WslSlowStartWait },
  { throwOnFailure, slowStartWaiter }: DrainStartOptions
): Promise<void> {
  const tooSlow = () => new Error('Legacy WSL auth drain inspect failed (timeout)')
  return wait.join(task, slowStartWaiter, 5_000, tooSlow).catch((error) => {
    if (!throwOnFailure) {
      console.warn('[codex-wsl-auth-drain] Failed to drain legacy runtime auth:', error)
      return
    }
    if (!(error instanceof LegacyWslAuthInspectUnavailableError)) {
      throw error
    }
    console.warn('[codex-wsl-auth-drain] Legacy runtime auth drain deferred:', error.message)
  })
}

export async function drainLegacyWslRuntimeAuth(
  options: LegacyWslRuntimeAuthDrainOptions,
  wait: WslSlowStartWait
): Promise<'complete' | 'pending'> {
  const distroKey = options.distro.trim().toLowerCase()
  const paths = resolveLegacyRuntimePaths(options.guestHomeLinuxPath)
  const inspection = await runWslStep({
    distro: options.distro,
    script: INSPECT_LEGACY_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 2 * 1024 * 1024,
    wait
  })
  // Past here a launch may only go on with an older login if the inspect was quick, as it always was.
  const slowStart = wait.slow ? wait : undefined
  const note = (outcome: LegacyWslAuthDrainOutcome) =>
    noteLegacyWslAuthDrainOutcome(distroKey, outcome)
  if (inspection.code === MARKER_PRESENT_EXIT) {
    note('nothing')
    return 'complete'
  }
  if (inspection.code === LEGACY_HOME_ABSENT_EXIT) {
    // Finalizing can still fail, so the outcome is only known afterwards.
    const status = options.legacyPanePresent
      ? 'pending'
      : await finalizeAbsentLegacyAuth(options.distro, paths, slowStart)
    note('nothing')
    return status
  }
  if (inspection.code === SOURCE_AUTH_ABSENT_EXIT) {
    note('nothing')
    return 'pending'
  }
  if (!slowStart && inspectNeverStarted(inspection)) {
    throw new LegacyWslAuthInspectUnavailableError(
      describeDrainStepFailure('inspect', inspection, true)
    )
  }
  assertSuccessfulDrainStep('inspect', inspection)

  const payload = inspectPayload(inspection.stdout)
  const inspected = payload === null ? null : parseLegacyRuntimeInspection(payload)
  if (!inspected) {
    if (slowStart) {
      throw new Error('Legacy WSL auth drain could not read the inspected login')
    }
    note('deferred')
    return 'pending'
  }
  const destination = await options.resolveDestination(inspected.authContents, slowStart)
  if (!destination) {
    note('deferred')
    return 'pending'
  }
  const freshness = compareCodexAuthFreshness(inspected.authContents, destination.authContents)
  const promoteAuth =
    freshness !== null && codexAuthIsFresher(inspected.authContents, destination.authContents)
  const deleteSource = !options.legacyPanePresent && freshness !== null
  const sessionBridgeRoute = [
    paths.runtimeHome,
    destination.linuxHomePath,
    options.legacyPanePresent ? 'retained' : 'released'
  ].join('\0')
  const bridgeAllSessions =
    deleteSource || pendingSessionBridgeRouteByDistro.get(distroKey) !== sessionBridgeRoute
  const result = await runWslStep({
    distro: options.distro,
    script: APPLY_LEGACY_AUTH_SCRIPT,
    args: [
      paths.runtimeHome,
      paths.activeHome,
      paths.marker,
      destination.linuxHomePath,
      sha256(inspected.authContents),
      sha256(destination.authContents),
      promoteAuth ? '1' : '0',
      deleteSource ? '1' : '0',
      inspected.credentials.kind === 'present' ? sha256(inspected.credentials.contents) : 'missing',
      bridgeAllSessions ? 'full' : 'recent'
    ],
    timeoutMs: bridgeAllSessions ? WSL_SESSION_BRIDGE_TIMEOUT_MS : 5_000,
    maxOutputBytes: 16 * 1024,
    wait: slowStart
  })
  try {
    assertSuccessfulDrainStep('apply', result)
  } catch (error) {
    // A marker found on recovery means the apply finished despite its exit; a throw notes failed.
    const recovered = await recoverAfterFailedApply(options.distro, paths, slowStart)
    note(recovered === 'complete' ? 'drained' : 'failed')
    if (slowStart && recovered !== 'complete') {
      throw error
    }
    return recovered
  }
  note('drained')
  if (!deleteSource) {
    rememberPendingRoute(distroKey, sessionBridgeRoute)
  }
  return deleteSource ? 'complete' : 'pending'
}

async function recoverAfterFailedApply(
  distro: string,
  paths: ReturnType<typeof resolveLegacyRuntimePaths>,
  slowStart: WslSlowStartWait | undefined
): Promise<'complete' | 'pending'> {
  const recovery = await runWslStep({
    distro,
    script: INSPECT_LEGACY_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 2 * 1024 * 1024,
    wait: slowStart
  })
  if (recovery.code === MARKER_PRESENT_EXIT) {
    return 'complete'
  }
  if (
    !recovery.timedOut &&
    (recovery.code === 0 ||
      recovery.code === SOURCE_AUTH_ABSENT_EXIT ||
      recovery.code === LEGACY_HOME_ABSENT_EXIT)
  ) {
    return 'pending'
  }
  assertSuccessfulDrainStep('recover', recovery)
  return 'pending'
}

function resolveLegacyRuntimePaths(guestHomeLinuxPath: string): {
  activeHome: string
  marker: string
  runtimeHome: string
} {
  const runtimeHome = wslCodexRuntimeHomeForGuestHome(guestHomeLinuxPath)
  const runtimeRoot = pathPosix.dirname(runtimeHome)
  return {
    activeHome: pathPosix.join(runtimeRoot, 'active', 'wsl', 'home'),
    marker: pathPosix.join(runtimeRoot, DRAIN_MARKER_NAME),
    runtimeHome
  }
}

async function finalizeAbsentLegacyAuth(
  distro: string,
  paths: ReturnType<typeof resolveLegacyRuntimePaths>,
  slowStart: WslSlowStartWait | undefined
): Promise<'complete' | 'pending'> {
  const result = await runWslStep({
    distro,
    script: FINALIZE_ABSENT_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 16 * 1024,
    wait: slowStart
  })
  if (result.code === LEGACY_HOME_STILL_PRESENT_EXIT) {
    return 'pending'
  }
  assertSuccessfulDrainStep('finalize', result)
  return 'complete'
}

function assertSuccessfulDrainStep(
  step: string,
  result: { code: number | null; stdout: string; stderr: string; timedOut: boolean }
): void {
  if (result.code === 0 && !result.timedOut) {
    return
  }
  throw new Error(describeDrainStepFailure(step, result))
}

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex')
}
