import { performance } from 'node:perf_hooks'
import type {
  BunAotRolloutEnrollment,
  BunAotStagedHelper
} from '#shared/runtime/bun-aot-rollout-policy'
import type { BunAotHelperSwitchState } from '#shared/telemetry/schemas/telemetry-bun-aot-event-schemas'
import { isHostQuitPending, isHostShuttingDown } from '../host/host-shutdown-state'
import { readProcessRssMb } from './bun-aot-helper-memory'
import {
  bunAotHelperKey,
  resetHelperSessionHealthForTests,
  setHelperSessionHealthSink,
  telemetryRole,
  trackHelperExit,
  watchHelperMemory,
  type BunAotHealthRole,
  type BunAotHelper,
  type BunAotHelperHealthProbe,
  type BunAotRuntimeHealthPayload,
  type BunAotRuntimeHealthSink
} from './bun-aot-helper-session-health'
export type { BunAotHealthRole, BunAotRuntimeHealthPayload, BunAotRuntimeHealthSink }

type BunAotHealthRuntimeMode = 'bun_aot' | 'electron_node'

type DaemonKind = NonNullable<BunAotRuntimeHealthPayload['daemon_kind']>

type BunAotStartupFailureDetails = {
  elapsedMs?: number
  exitCode?: number | null
  deferTelemetry?: boolean
  enrollment?: BunAotRolloutEnrollment
  runtimeMode?: BunAotHealthRuntimeMode
  daemonKind?: DaemonKind
  /** Set when Bun was given up on without having failed. */
  missedStart?: BunAotMissedStart
  daemonLaunch?: BunAotDaemonLaunch
}

/** `not_started`: its time was gone before it began. `no_answer`: it never ran, or ran too slowly. */
export type BunAotMissedStart = 'not_started' | 'no_answer'

export type BunAotDaemonLaunch = Pick<
  BunAotRuntimeHealthPayload,
  'launch_step' | 'launch_job' | 'launch_time_left' | 'previous_job_wait' | 'launch_slept'
>

type BunAotFailureCounted = BunAotRuntimeHealthPayload['failure_counted']

type BunAotFallbackObserver = (childRole: BunAotHealthRole, fallbackReason: string) => void
type BunAotReadyObserver = (childRole: BunAotHealthRole) => void

/** Keeps a separately ramped helper's failures and enrollment away from the shared circuit breaker. */
type BunAotStagedRoleHealth = {
  enrollment: BunAotRolloutEnrollment
  onFallback: (fallbackReason: string, missedStart?: BunAotMissedStart) => BunAotFailureCounted
  /** True when the start before this one was given up on without an answer. */
  onReady: () => boolean
}

const MAX_FAILURE_EVENTS_PER_ROLE = 3

let activeSink: BunAotRuntimeHealthSink | null = null
let activeEnrollment: BunAotRolloutEnrollment | undefined
let fallbackObserver: BunAotFallbackObserver | null = null
let readyObserver: BunAotReadyObserver | null = null
const stagedRoles = new Map<BunAotHealthRole, BunAotStagedRoleHealth>()
const helperSwitches = new Map<
  BunAotHealthRole,
  { name: BunAotStagedHelper; state: BunAotHelperSwitchState }
>()
const reported = new Set<string>()
const failureEventCounts = new Map<string, number>()
const trackedStartupChildren = new WeakMap<
  object,
  { role: BunAotHealthRole; runtimeMode: BunAotHealthRuntimeMode; startedAt: number }
>()

function sanitizeFailureReason(reason: string): string {
  const normalized = reason
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96)
  return normalized.length > 0 ? normalized : 'startup_failed'
}

export function setBunAotStagedRoleHealth(
  role: BunAotHealthRole,
  health: BunAotStagedRoleHealth
): void {
  stagedRoles.set(role, health)
}

/** What a helper's own rollout switch said the last time a launch asked it. */
export function setBunAotHelperSwitch(
  role: BunAotHealthRole,
  name: BunAotStagedHelper,
  state: BunAotHelperSwitchState
): void {
  helperSwitches.set(role, { name, state })
}

function enrollmentForRole(role: BunAotHealthRole): BunAotRolloutEnrollment | undefined {
  return stagedRoles.get(role)?.enrollment ?? activeEnrollment
}

function notifyFallback(
  role: BunAotHealthRole,
  reason: string,
  missedStart?: BunAotMissedStart
): BunAotFailureCounted {
  const staged = stagedRoles.get(role)
  if (staged) {
    return staged.onFallback(reason, missedStart)
  }
  fallbackObserver?.(role, reason)
  return undefined
}

export function registerBunAotStartupChild(
  child: object,
  role: BunAotHealthRole,
  runtimeMode: BunAotHealthRuntimeMode = 'bun_aot'
): void {
  trackedStartupChildren.set(child, { role, runtimeMode, startedAt: performance.now() })
}

export function clearBunAotStartupChild(child: object): void {
  trackedStartupChildren.delete(child)
}

export function recordBunAotChildPreReadyFault(
  child: object,
  reason = 'startup_failed',
  details?: BunAotStartupFailureDetails
): {
  role: BunAotHealthRole
  runtimeMode: BunAotHealthRuntimeMode
  elapsedMs: number
  enrollment: BunAotRolloutEnrollment | undefined
} | null {
  const tracked = trackedStartupChildren.get(child)
  if (!tracked) {
    return null
  }
  trackedStartupChildren.delete(child)
  const elapsedMs =
    details?.elapsedMs ?? Math.max(0, Math.round(performance.now() - tracked.startedAt))
  if (tracked.runtimeMode === 'electron_node') {
    if (!details?.deferTelemetry) {
      trackBunAotStartupDiagnostic(tracked.role, reason, {
        ...details,
        elapsedMs,
        runtimeMode: 'electron_node'
      })
    }
    return { role: tracked.role, runtimeMode: 'electron_node', elapsedMs, enrollment: undefined }
  }
  const enrollment = details?.enrollment ?? enrollmentForRole(tracked.role)
  recordBunAotStartupFailure(tracked.role, reason, { ...details, elapsedMs, enrollment })
  return { role: tracked.role, runtimeMode: 'bun_aot', elapsedMs, enrollment }
}

export function setBunAotRuntimeHealthSink(sink: BunAotRuntimeHealthSink | null): void {
  activeSink = sink
  setHelperSessionHealthSink(sink)
}

export function setBunAotHealthEnrollment(enrollment: BunAotRolloutEnrollment | undefined): void {
  activeEnrollment = enrollment
}

export function setBunAotFallbackObserver(observer: BunAotFallbackObserver | null): void {
  fallbackObserver = observer
}

export function setBunAotReadyObserver(observer: BunAotReadyObserver | null): void {
  readyObserver = observer
}

/**
 * Times a desktop helper from spawn to ready and emits `bun_aot_runtime_health` once per
 * helper and runtime per session when telemetry is enabled.
 */
export function startBunAotHelperHealthProbe(
  childRole: BunAotHealthRole,
  usesBunAotRuntime: boolean,
  daemonKind?: DaemonKind
): BunAotHelperHealthProbe {
  const startedAt = performance.now()
  const startedAtMs = Date.now()
  const runtimeMode: BunAotHealthRuntimeMode = usesBunAotRuntime ? 'bun_aot' : 'electron_node'
  const enrollment = usesBunAotRuntime ? enrollmentForRole(childRole) : undefined
  const helper: BunAotHelper = {
    runtime_mode: runtimeMode,
    ...telemetryRole(childRole, usesBunAotRuntime),
    ...(daemonKind ? { daemon_kind: daemonKind } : {}),
    ...(enrollment ? { enrollment } : {})
  }
  let done = false

  return {
    helper,
    markExited: (exit) => {
      if (done) {
        trackHelperExit(helper, startedAtMs, exit)
      }
    },
    markReady: (pid, isAlive) => {
      if (done) {
        return
      }
      done = true
      let isAfterSlowStart = false
      if (usesBunAotRuntime) {
        const staged = stagedRoles.get(childRole)
        if (staged) {
          isAfterSlowStart = staged.onReady()
        } else {
          readyObserver?.(childRole)
        }
      }
      if (pid !== undefined && isAlive) {
        watchHelperMemory({ helper, pid, startedAtMs, isAlive })
      }
      const sink = activeSink
      const key = bunAotHelperKey(helper)
      if (reported.has(key) || !sink?.isEnabled()) {
        return
      }
      reported.add(key)
      const readyMs = Math.max(0, Math.round(performance.now() - startedAt))
      // Off macOS the provider relay follows the shared rollout, not the daemon's switch.
      const helperSwitch =
        daemonKind === 'provider_relay' && process.platform !== 'darwin'
          ? undefined
          : ((daemonKind === 'terminal' ? helperSwitches.get('jit_daemon') : undefined) ??
            helperSwitches.get(childRole))
      void (pid === undefined ? Promise.resolve(undefined) : readProcessRssMb(pid)).then(
        (rssMb) => {
          const accepted = sink.track({
            ...helper,
            ...(helperSwitch
              ? { helper_switch: helperSwitch.state, helper_switch_name: helperSwitch.name }
              : {}),
            ready_ms: readyMs,
            ...(isAfterSlowStart ? { after_slow_start: true } : {}),
            ...(rssMb === undefined ? {} : { rss_mb: rssMb })
          })
          if (!accepted) {
            reported.delete(key)
          }
        }
      )
    }
  }
}

function trackDiagnosticFailure(
  runtimeMode: BunAotHealthRuntimeMode,
  childRole: BunAotHealthRole,
  fallbackReason: string,
  enrollment: BunAotRolloutEnrollment | undefined,
  details?: BunAotStartupFailureDetails,
  counted?: BunAotFailureCounted
): void {
  const sink = activeSink
  if (!sink?.isEnabled()) {
    return
  }
  const countKey = `${childRole}:${details?.daemonKind ?? ''}:${runtimeMode}`
  const seen = failureEventCounts.get(countKey) ?? 0
  if (seen >= MAX_FAILURE_EVENTS_PER_ROLE) {
    return
  }
  const elapsedMs =
    details?.elapsedMs !== undefined && Number.isFinite(details.elapsedMs)
      ? Math.max(0, Math.round(details.elapsedMs))
      : undefined
  const exitCode =
    typeof details?.exitCode === 'number' && Number.isInteger(details.exitCode)
      ? details.exitCode
      : undefined
  if (
    sink.track({
      runtime_mode: runtimeMode,
      // Only a fallback from Bun carries an enrollment on a Node row.
      ...telemetryRole(childRole, runtimeMode === 'bun_aot' || enrollment !== undefined),
      ...(details?.daemonKind ? { daemon_kind: details.daemonKind } : {}),
      ...(enrollment ? { enrollment } : {}),
      fallback_reason: fallbackReason,
      ...(elapsedMs === undefined ? {} : { failure_ms: elapsedMs }),
      ...(exitCode === undefined ? {} : { exit_code: exitCode }),
      ...(counted ? { failure_counted: counted } : {}),
      ...details?.daemonLaunch
    })
  ) {
    failureEventCounts.set(countKey, seen + 1)
  }
}

export function trackBunAotStartupDiagnostic(
  childRole: BunAotHealthRole,
  failureReason: string,
  details?: BunAotStartupFailureDetails
): void {
  if (isHostShuttingDown() || isHostQuitPending()) {
    return
  }
  const runtimeMode = details?.runtimeMode ?? 'bun_aot'
  trackDiagnosticFailure(
    runtimeMode,
    childRole,
    sanitizeFailureReason(failureReason),
    runtimeMode === 'bun_aot' ? (details?.enrollment ?? enrollmentForRole(childRole)) : undefined,
    details
  )
}

export function recordBunAotStartupFailure(
  childRole: BunAotHealthRole,
  failureReason: string,
  details?: BunAotStartupFailureDetails
): void {
  if (isHostShuttingDown() || isHostQuitPending()) {
    return
  }
  const reason = sanitizeFailureReason(failureReason)
  const enrollment = enrollmentForRole(childRole)
  const counted = notifyFallback(childRole, reason)
  if (!details?.deferTelemetry) {
    trackDiagnosticFailure('bun_aot', childRole, reason, enrollment, details, counted)
  }
}

export function recordBunAotFallback(
  childRole: BunAotHealthRole,
  fallbackReason: string,
  details?: BunAotStartupFailureDetails
): void {
  if (isHostShuttingDown() || isHostQuitPending()) {
    return
  }
  const reason = sanitizeFailureReason(fallbackReason)
  const enrollment = enrollmentForRole(childRole)
  const counted = notifyFallback(childRole, reason, details?.missedStart)
  trackDiagnosticFailure('electron_node', childRole, reason, enrollment, details, counted)
}

/** Stops the app version that started the terminal daemon from using Bun for it. */
type BunDaemonFailureHandler = (
  reason: 'crashed' | 'hung',
  launchedBy: string | undefined,
  endedByRestart?: boolean
) => Promise<{ saved: boolean; isThisVersion: boolean }>

let bunDaemonFailureHandler: BunDaemonFailureHandler | null = null

export function setBunDaemonFailureHandler(handler: BunDaemonFailureHandler | null): void {
  bunDaemonFailureHandler = handler
}

/** Null where the daemon has no switch of its own, such as in `orca serve` and on servers. */
export function getBunDaemonFailureHandler(): BunDaemonFailureHandler | null {
  return bunDaemonFailureHandler
}

export function resetBunAotRuntimeHealthForTests(): void {
  bunDaemonFailureHandler = null
  reported.clear()
  failureEventCounts.clear()
  stagedRoles.clear()
  helperSwitches.clear()
  resetHelperSessionHealthForTests()
  activeSink = null
  activeEnrollment = undefined
  fallbackObserver = null
  readyObserver = null
}
