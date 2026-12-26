import { createHash } from 'node:crypto'
import { posix as pathPosix } from 'node:path'
import { wslCodexRuntimeHomeForGuestHome } from '../../pty/shell-startup/codex-home-wsl-env'
import { WSL_SESSION_BRIDGE_TIMEOUT_MS } from '../../codex/history/bridges/wsl-codex-session-bridge-script'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  assertSuccessfulDrainStep,
  describeDrainStepFailure,
  inspectNeverStarted,
  inspectPayload,
  LegacyWslAuthInspectUnavailableError,
  LegacyWslInspectNotStartedError,
  logDrainFailure,
  parseLegacyRuntimeInspection,
  refuseUnknown
} from './legacy-wsl-runtime-auth-inspect-outcome'
import { compareCodexAuthFreshness, codexAuthIsFresher } from '../credentials/codex-auth-identity'
import {
  APPLY_LEGACY_AUTH_SCRIPT,
  INSPECT_LEGACY_AUTH_SCRIPT,
  INSPECT_STARTED_MARKER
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
  type LegacyWslAuthDrainOutcome,
  type LegacyWslAuthDrainStartOptions,
  type LegacyWslAuthDrainStatus,
  type LegacyWslRuntimeAuthDestinationResult,
  type RunningDrain
} from './legacy-wsl-auth-drain-outcomes'
import { noteKilledWslBoot, noteWslAnswered } from './killed-wsl-boot'
import { DRAIN_MARKER_NAME } from './legacy-wsl-auth-drain-marker'
import { dropLegacyWslAuthProof } from './legacy-wsl-auth-free-distros'

type LegacyWslRuntimeAuthDrainOptions = {
  distro: string
  guestHomeLinuxPath: string
  legacyPanePresent: boolean
  resolveDestination: (
    runtimeAuthContents: string
  ) => LegacyWslRuntimeAuthDestinationResult | Promise<LegacyWslRuntimeAuthDestinationResult>
}

const drainQueueByDistro = new Map<string, RunningDrain>()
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
  startOptions: LegacyWslAuthDrainStartOptions = {}
): Promise<void> {
  const key = options.distro.trim().toLowerCase()
  if (completedDistroKeys.has(key)) {
    return Promise.resolve()
  }
  // Coalesce callers so polling a pending migration cannot build an unbounded promise chain.
  const inFlight = drainQueueByDistro.get(key)
  if (inFlight) {
    if (inFlight.unknownError && startOptions.paneStartWatch) {
      startOptions.paneStartWatch.waited ??= 'drain'
    }
    if (!startOptions.throwOnFailure) {
      return logDrainFailure(inFlight.task)
    }
    const shared = (): Promise<void> => {
      startOptions.signal?.throwIfAborted()
      // Another account's launch checks for itself, as it would without the slow start; a repeat
      // takes another repeat's word, never an ordinary drain's.
      const home = startOptions.unknownError ? startOptions.askedHome : startOptions.codexHome?.()
      const checksItself = inFlight.unknownError
        ? home !== inFlight.askedHome
        : Boolean(startOptions.unknownError)
      const { unknownError } = inFlight
      return checksItself
        ? startLegacyWslRuntimeAuthDrain(options, startOptions)
        : refuseUnknown(inFlight.task, options.distro, { ...startOptions, unknownError })
    }
    return inFlight.task.then(shared, shared)
  }
  const next = drainLegacyWslRuntimeAuth(options, Boolean(startOptions.unknownError)).then(
    (status) => {
      if (status === 'complete') {
        rememberCompletedDistro(key)
      }
      return status
    },
    (error: unknown) => {
      if (!(error instanceof LegacyWslAuthInspectUnavailableError)) {
        void dropLegacyWslAuthProof(options.distro, 'unknown')
      }
      noteLegacyWslAuthDrainOutcome(
        key,
        error instanceof LegacyWslAuthInspectUnavailableError ? 'deferred' : 'failed'
      )
      throw error
    }
  )
  const { unknownError, askedHome } = startOptions
  drainQueueByDistro.set(key, { task: next, unknownError, askedHome })
  const clearQueue = (): void => {
    if (drainQueueByDistro.get(key)?.task === next) {
      drainQueueByDistro.delete(key)
    }
  }
  void next.then(clearQueue, clearQueue)
  return startOptions.throwOnFailure
    ? refuseUnknown(next, options.distro, startOptions)
    : logDrainFailure(next)
}

/** The drain now running for a distro, whoever asked for it. */
export function runningLegacyWslRuntimeAuthDrain(
  distro: string
): Promise<LegacyWslAuthDrainStatus> | undefined {
  return drainQueueByDistro.get(distro.trim().toLowerCase())?.task
}

export async function drainLegacyWslRuntimeAuth(
  options: LegacyWslRuntimeAuthDrainOptions,
  isRepeat = false
): Promise<LegacyWslAuthDrainStatus> {
  const distroKey = options.distro.trim().toLowerCase()
  const paths = resolveLegacyRuntimePaths(options.guestHomeLinuxPath)
  const inspection = await runWslProcess({
    distro: options.distro,
    loginPath: 'none',
    script: INSPECT_LEGACY_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 2 * 1024 * 1024
  })
  if (inspection.stdout.includes(INSPECT_STARTED_MARKER)) {
    noteWslAnswered(options.distro)
  }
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
      : await finalizeAbsentLegacyAuth(options.distro, paths)
    note('nothing')
    return status
  }
  if (inspection.code === SOURCE_AUTH_ABSENT_EXIT) {
    note('nothing')
    return 'pending'
  }
  if (inspectNeverStarted(inspection)) {
    throw new LegacyWslAuthInspectUnavailableError(
      describeDrainStepFailure('inspect', inspection, true)
    )
  }
  if (inspection.timedOut && !inspection.stdout.includes(INSPECT_STARTED_MARKER)) {
    noteKilledWslBoot(options.distro, isRepeat)
    throw new LegacyWslInspectNotStartedError(describeDrainStepFailure('inspect', inspection))
  }
  assertSuccessfulDrainStep('inspect', inspection)
  void dropLegacyWslAuthProof(options.distro, 'left')

  const clipped = isRepeat && inspection.outputTruncated
  const payload = clipped ? null : inspectPayload(inspection.stdout)
  const inspected = payload === null ? null : parseLegacyRuntimeInspection(payload)
  if (!inspected) {
    note('deferred')
    return 'unknown'
  }
  const destination = await options.resolveDestination(inspected.authContents)
  if (!destination || destination === 'no-matching-login') {
    note('deferred')
    return destination ? 'pending' : 'unknown'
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
  const result = await runWslProcess({
    distro: options.distro,
    loginPath: 'none',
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
    maxOutputBytes: 16 * 1024
  })
  try {
    assertSuccessfulDrainStep('apply', result)
  } catch {
    // A marker found on recovery means the apply finished despite its exit; a throw notes failed.
    const recovered = await recoverAfterFailedApply(options.distro, paths)
    note(recovered === 'complete' ? 'drained' : 'failed')
    return recovered === 'complete' ? recovered : 'unknown'
  }
  note('drained')
  if (!deleteSource) {
    rememberPendingRoute(distroKey, sessionBridgeRoute)
  }
  return deleteSource ? 'complete' : 'pending'
}

async function recoverAfterFailedApply(
  distro: string,
  paths: ReturnType<typeof resolveLegacyRuntimePaths>
): Promise<'complete' | 'pending'> {
  const recovery = await runWslProcess({
    distro,
    loginPath: 'none',
    script: INSPECT_LEGACY_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 2 * 1024 * 1024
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
  paths: ReturnType<typeof resolveLegacyRuntimePaths>
): Promise<'complete' | 'pending'> {
  const result = await runWslProcess({
    distro,
    loginPath: 'none',
    script: FINALIZE_ABSENT_AUTH_SCRIPT,
    args: [paths.runtimeHome, paths.activeHome, paths.marker],
    timeoutMs: 5_000,
    maxOutputBytes: 16 * 1024
  })
  if (result.code === LEGACY_HOME_STILL_PRESENT_EXIT) {
    return 'pending'
  }
  assertSuccessfulDrainStep('finalize', result)
  return 'complete'
}

function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex')
}
