import type { CrashReportBreadcrumbData } from '../../../../shared/crash-reporting/crash-reporting'
import {
  recordCoalescedDurableCrashBreadcrumb,
  recordDurableCrashBreadcrumb
} from '../../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { getSystemPowerState } from '../../../power/system-power-lifecycle'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { ProfileStateWriterEvent } from './profile-state-writer-protocol'
import { profileStateWriterFailureOutcome } from './profile-state-writer-errors'

export type ProfileStateWriterDiagnosticRequest = {
  command: string
  requestId: number
  acknowledgedRevision: number
}

// Exclude payloads, paths and profile IDs from diagnostic fields.
function errorFields(error: unknown): CrashReportBreadcrumbData {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'unknown'
  return { errorCode: code, outcome: profileStateWriterFailureOutcome(error) }
}

export type ProfileStateWriterSlowPhase = 'awaiting-reply' | 'awaiting-exit'

/** Monotonic wait duration, including stalled loops, rather than CPU time. */
export function recordProfileStateWriterSlow(
  request: ProfileStateWriterDiagnosticRequest & {
    phase: ProfileStateWriterSlowPhase
    elapsedMs: number
  }
): void {
  // Coalesce consecutive slow requests from one stall.
  recordCoalescedDurableCrashBreadcrumb({
    name: 'profile_state_writer_slow',
    data: request,
    coalesceKey: 'profile_state_writer_slow',
    minIntervalMs: 60_000
  })
}

export function recordProfileStateWriterFault(
  error: unknown,
  active: { command: string; id: number } | undefined,
  acknowledgedRevision: number,
  exitCode?: number
): void {
  recordDurableCrashBreadcrumb('profile_state_writer_failed', {
    ...errorFields(error),
    ...(active && { command: active.command, requestId: active.id }),
    acknowledgedRevision,
    ...(exitCode === undefined ? {} : { exitCode }),
    powerState: getSystemPowerState()
  })
}

export function recordProfileStateWriteFailureReport(
  error: unknown,
  presentation: 'dialog' | 'deferred' | 'suppressed' | 'duplicate'
): void {
  recordDurableCrashBreadcrumb('profile_state_write_failure_reported', {
    ...errorFields(error),
    presentation
  })
}

export function recordSaveBaselineInPlaceMismatch(domain: string, trigger: 'save' | 'idle'): void {
  recordCoalescedDurableCrashBreadcrumb({
    name: 'save_baseline_in_place_mismatch',
    data: { domain, trigger },
    coalesceKey: `save_baseline_in_place_mismatch:${domain}`,
    minIntervalMs: 60_000,
    flushMode: 'async'
  })
}

export function recordPartsTreeChunkHashMismatch(
  domain: string,
  trigger: 'patch' | 'idle',
  count = 1
): void {
  recordCoalescedDurableCrashBreadcrumb({
    name: 'parts_tree_chunk_hash_mismatch',
    data: { domain, trigger, count },
    coalesceKey: `parts_tree_chunk_hash_mismatch:${domain}`,
    minIntervalMs: 60_000,
    flushMode: 'async'
  })
}

export function handleProfileStateWriterEvent(event: ProfileStateWriterEvent): void {
  if (event.event === 'parts-hash-mismatch') {
    recordLayoutFallback('parts_tree.chunk_hash_mismatch')
    recordPartsTreeChunkHashMismatch(event.domain, event.trigger)
  }
}
