import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { WSL_DRIVE_UNC_STATE_DISPOSITIONS } from '#shared/wsl-move/wsl-drive-unc-state-dispositions'
import {
  recordCoalescedDurableCrashBreadcrumb,
  recordDurableCrashBreadcrumb
} from '../../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { getSystemPowerState } from '../../../power/system-power-lifecycle'
import {
  encodeProfileStateWriterError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'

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

export function recordProfileStateWriteRefusal(error: unknown): void {
  const data = encodeProfileStateWriterError(error)
  const domain =
    data.domain && Object.hasOwn(WSL_DRIVE_UNC_STATE_DISPOSITIONS, data.domain)
      ? data.domain
      : 'unknown'
  const sqliteCode = data.sqliteCode ?? data.cause?.errcode ?? null
  const name = 'profile_state_write_refused'
  recordCoalescedDurableCrashBreadcrumb({
    name,
    coalesceKey: `${name}:${data.code}:${domain}:${sqliteCode}`,
    minIntervalMs: 10 * 60_000,
    data: {
      errorCode: data.code,
      outcome: data.outcome,
      domain,
      expectedRevision: data.expectedRevision ?? null,
      actualRevision: data.actualRevision ?? null,
      rowRevision: data.rowRevision ?? null,
      sqliteCode
    }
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
