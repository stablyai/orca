import { performance } from 'node:perf_hooks'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { ControlRenewalFlush } from '../control-leases/control-renewal-batch.js'
import type { ControlRenewalOutcome } from '../control-leases/control-renewal-statement.js'
import type { CellInventoryHoldCounts } from '../database/cell-inventory-hold-samples.js'
import type { PostgresPoolPressureCounts } from '../database/postgres-pool-pressure.js'
import type { StickySlotSample } from '../database/sticky-slot-statements.js'

export type RelayRuntimeCounts = {
  totalConnections: number
  inFlightConnections?: number
  reservedConnectionUnits?: number
  enforcedConnectionUnits?: number
  preAuthConnections: number
  controls: number
  splices: number
  pendingSplices: number
  queuedBytes: number
  // Resume audit rows a memory cell dropped since boot; the watcher pages on any.
  resumeAuditDropped?: number
}

export function observedRelayRequests(counts: RelayRuntimeCounts): number {
  return counts.preAuthConnections + counts.controls + counts.splices + counts.pendingSplices
}

export type RelayProcessCounts = RelayRuntimeCounts &
  PostgresPoolPressureCounts &
  Partial<CellInventoryHoldCounts>

export type RegionalRehomeRuntimeSafety = {
  observedAt: number
  sqlFailures: number
  reconnects: number
  controlActivityRecoveryFailures: number
}

export type RegionalRehomeSafetySnapshot = RegionalRehomeRuntimeSafety & {
  databasePoolWaiting: number
  databasePoolWaitersMax: number
  databasePoolWaitMsMax: number
}

export type AssignmentAdmissionOutcome =
  | 'sticky'
  | 'sticky-rejected'
  | 'placement'
  | 'placement-rejected'
  | 'drain-return'
  | 'drain-return-deferred'

export type AssignmentAdmissionLane = 'sticky' | 'placement' | 'drain-return'

export type EdgeAssignmentDirection = 'enter' | 'leave'

export type EdgeAssignmentFailureCause =
  | 'pool-wait'
  | 'dial-failed'
  | 'connection-terminated'
  | 'edge-move-busy'
  | 'other'

// Separate scheduled drain 503s or every fast drain trips availability gates.
export type AssignmentUnavailableCause =
  | 'disabled'
  | 'sticky-lane'
  | 'sticky-verify-database'
  | 'placement-lane'
  | 'drain-return-deferred'
  | 'database'
  | 'relay_capacity_exhausted'
  | 'relay_connection_headroom_exhausted'
  | 'relay_home_cell_unavailable'
  | 'relay_assignment_row_busy'
  // Reserve placement: a starting director's map, a never-seen host with the database down, or intake.
  | 'reserve-map-incomplete'
  | 'reserve-database'
  | 'reserve-paced'
  // Intake pacing for a host re-asking off a draining cell: scheduled by the drain, like a deferral.
  | 'reserve-paced-drained'
  // Pre-admission relay edge transitions (leaveEdge / moveToEdge).
  | `edge-${EdgeAssignmentDirection}-${EdgeAssignmentFailureCause}`

// Row-lock waiters seen in one pg_stat_activity sample, by who waits, on which
// table, behind whom. Roles come from each pool's application_name.
export type DatabaseLockWaitSample = {
  waiterRole: string
  table: string
  holderRole: string
  waiters: number
}[]

export type RelayRuntimeObserver = {
  recordAuth(success: boolean): void
  recordForwardedBytes(bytes: number): void
  recordHttp(durationMs: number): void
  recordReconnect(): void
  recordSql(durationMs: number, success: boolean): void
  recordControlRenewal?(durationMs: number, outcome: ControlRenewalOutcome): void
  recordControlRenewalFlush?(flush: ControlRenewalFlush): void
  recordControlActivityRecovery?(success: boolean): void
  recordAssignmentAdmission?(outcome: AssignmentAdmissionOutcome): void
  recordAssignmentRejectionReason?(lane: AssignmentAdmissionLane, reason: string): void
  recordDrainReturnRetryAfter?(seconds: number): void
  recordAdmissionServiceMs?(lane: 'sticky' | 'drain-return', durationMs: number): void
  recordStickySlot?(sample: StickySlotSample): void
  recordAssignmentUnavailable?(cause: AssignmentUnavailableCause): void
  recordDatabaseLockWaitSample?(sample: DatabaseLockWaitSample): void
  recordRegionRequest?(region: RelayRegion | undefined): void
  recordRegionSelection?(input: {
    targetRegion: RelayRegion
    selectedRegion?: RelayRegion
    fallback: boolean
  }): void
  recordControlClose?(code: number): void
  recordPostProofClose?(reason: string): void
  recordSpliceClose?(trigger: string): void
  recordClientAcceptAbandoned?(stage: RelayClientAcceptStage, elapsedMs: number): void
  recordClientAcceptCompleted?(sample: RelayClientAcceptSample): void
  // Every phone refusal by close code, and the phone-path failures the watcher reads.
  recordPhoneRejection?(code: number): void
  recordPhoneAttachDeadline?(): void
  recordPhoneAcceptDatabaseError?(): void
  recordResumeConfirmFailure?(code: string): void
  recordResumeRenewalFailure?(): void
  recordControlRtt?(rttMs: number): void
  recordHostPreAuth?(path: HostPreAuthPath, outcome: HostPreAuthOutcome, durationMs: number): void
}

// Hello decision source: reserve memory, database assignment, or beforeCheck for pre-check refusals/errors.
export type HostPreAuthPath = 'beforeCheck' | 'db' | 'reserve'

// Abandoned: the host hung up before a decision, or before the cell could act on one.
export type HostPreAuthOutcome = 'admitted' | 'refused' | 'abandoned'

// Which serialized accept step the phone had already hung up behind.
export type RelayClientAcceptStage = 'assignment' | 'credential' | 'activity'

// Attach/basis durations join pre-attach steps only once the host data leg completes acceptance.
export type RelayClientAcceptTimedStage = RelayClientAcceptStage | 'attach' | 'basis'

export const RELAY_CLIENT_ACCEPT_TIMED_STAGES = [
  'assignment',
  'credential',
  'activity',
  'attach',
  'basis'
] as const satisfies readonly RelayClientAcceptTimedStage[]

export type RelayClientAcceptSample = {
  totalMs: number
  stageMs: Record<RelayClientAcceptTimedStage, number>
  phonePath?: 'db' | 'memory'
}

export function timedRelayOperation<T>(
  operation: () => Promise<T>,
  observe: (durationMs: number, success: boolean) => void,
  isExpectedError: (error: unknown) => boolean = () => false
): Promise<T> {
  const startedAt = performance.now()
  return operation().then(
    (result) => {
      observe(performance.now() - startedAt, true)
      return result
    },
    (error: unknown) => {
      observe(performance.now() - startedAt, isExpectedError(error))
      throw error
    }
  )
}
