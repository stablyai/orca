import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { runProcess } from '@orca/process-host'
import type { BunAotRolloutEnrollment } from '../../shared/runtime/bun-aot-rollout-policy'
import { isHostQuitPending, isHostShuttingDown } from '../startup/quit/host-shutdown-state'

export type BunAotHealthRole = 'daemon' | 'jit_daemon' | 'backend' | 'scanner' | 'sidecar'
export type BunAotHealthRuntimeMode = 'bun_aot' | 'electron_node'

export type BunAotRuntimeHealthPayload = {
  runtime_mode: BunAotHealthRuntimeMode
  child_role: BunAotHealthRole
  enrollment?: BunAotRolloutEnrollment
  ready_ms?: number
  failure_ms?: number
  rss_mb?: number
  fallback_reason?: string
  exit_code?: number
}

export type BunAotStartupFailureDetails = {
  elapsedMs?: number
  exitCode?: number | null
  deferTelemetry?: boolean
  enrollment?: BunAotRolloutEnrollment
  runtimeMode?: BunAotHealthRuntimeMode
}

export type BunAotRuntimeHealthSink = {
  isEnabled: () => boolean
  track: (payload: BunAotRuntimeHealthPayload) => boolean
}

type BunAotFallbackObserver = (childRole: BunAotHealthRole, fallbackReason: string) => void
type BunAotReadyObserver = (childRole: BunAotHealthRole) => void

/** Keeps a separately ramped helper's failures and enrollment away from the shared circuit breaker. */
export type BunAotStagedRoleHealth = {
  enrollment: BunAotRolloutEnrollment
  onFallback: (fallbackReason: string) => void
  onReady: () => void
}

const RSS_SAMPLE_TIMEOUT_MS = 2_000
const MAX_FAILURE_EVENTS_PER_ROLE = 3

let activeSink: BunAotRuntimeHealthSink | null = null
let activeEnrollment: BunAotRolloutEnrollment | undefined
let fallbackObserver: BunAotFallbackObserver | null = null
let readyObserver: BunAotReadyObserver | null = null
const stagedRoles = new Map<BunAotHealthRole, BunAotStagedRoleHealth>()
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

function enrollmentForRole(role: BunAotHealthRole): BunAotRolloutEnrollment | undefined {
  return stagedRoles.get(role)?.enrollment ?? activeEnrollment
}

function notifyFallback(role: BunAotHealthRole, reason: string): void {
  const staged = stagedRoles.get(role)
  if (staged) {
    staged.onFallback(reason)
  } else {
    fallbackObserver?.(role, reason)
  }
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

async function readProcessRssMb(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === 'win32') {
    return undefined
  }
  if (process.platform === 'linux') {
    try {
      const status = await readFile(`/proc/${String(pid)}/status`, 'utf8')
      const match = /^VmRSS:\s*(\d+)\s+kB$/m.exec(status)
      if (!match) {
        return undefined
      }
      const rssKb = Number.parseInt(match[1], 10)
      return Number.isFinite(rssKb) && rssKb > 0 ? Math.round(rssKb / 1024) : undefined
    } catch {
      return undefined
    }
  }
  try {
    const result = await runProcess({
      program: 'ps',
      args: ['-o', 'rss=', '-p', String(pid)],
      timeoutMs: RSS_SAMPLE_TIMEOUT_MS,
      maxOutputBytes: 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
    })
    const rssKb = Number.parseInt(result.stdout.trim(), 10)
    return result.code === 0 && Number.isFinite(rssKb) && rssKb > 0
      ? Math.round(rssKb / 1024)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Times a desktop helper from spawn to ready and emits `bun_aot_runtime_health` once per
 * `(child_role, runtime_mode)` per session when telemetry is enabled.
 */
export function startBunAotHelperHealthProbe(
  childRole: BunAotHealthRole,
  usesBunAotRuntime: boolean
): { markReady: (pid?: number) => void } {
  const startedAt = performance.now()
  const runtimeMode: BunAotHealthRuntimeMode = usesBunAotRuntime ? 'bun_aot' : 'electron_node'
  let done = false

  return {
    markReady: (pid?: number) => {
      if (done) {
        return
      }
      done = true
      if (usesBunAotRuntime) {
        const staged = stagedRoles.get(childRole)
        if (staged) {
          staged.onReady()
        } else {
          readyObserver?.(childRole)
        }
      }
      const sink = activeSink
      const key = `${childRole}:${runtimeMode}`
      if (reported.has(key) || !sink?.isEnabled()) {
        return
      }
      reported.add(key)
      const readyMs = Math.max(0, Math.round(performance.now() - startedAt))
      void (pid === undefined ? Promise.resolve(undefined) : readProcessRssMb(pid)).then(
        (rssMb) => {
          const enrollment = enrollmentForRole(childRole)
          const accepted = sink.track({
            runtime_mode: runtimeMode,
            child_role: childRole,
            ...(runtimeMode === 'bun_aot' && enrollment ? { enrollment } : {}),
            ready_ms: readyMs,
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
  details?: BunAotStartupFailureDetails
): void {
  const sink = activeSink
  if (!sink?.isEnabled()) {
    return
  }
  const countKey = `${childRole}:${runtimeMode}`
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
      child_role: childRole,
      ...(enrollment ? { enrollment } : {}),
      fallback_reason: fallbackReason,
      ...(elapsedMs === undefined ? {} : { failure_ms: elapsedMs }),
      ...(exitCode === undefined ? {} : { exit_code: exitCode })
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
  notifyFallback(childRole, reason)
  if (!details?.deferTelemetry) {
    trackDiagnosticFailure('bun_aot', childRole, reason, enrollment, details)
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
  notifyFallback(childRole, reason)
  trackDiagnosticFailure('electron_node', childRole, reason, enrollment, details)
}

export function resetBunAotRuntimeHealthForTests(): void {
  reported.clear()
  failureEventCounts.clear()
  stagedRoles.clear()
  activeSink = null
  activeEnrollment = undefined
  fallbackObserver = null
  readyObserver = null
}
