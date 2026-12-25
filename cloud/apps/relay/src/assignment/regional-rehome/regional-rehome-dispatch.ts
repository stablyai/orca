import { performance } from 'node:perf_hooks'
import type {
  IdleRegionalRehomeCommit,
  IdleRegionalRehomeRequest
} from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { assignmentRow } from '../assignment-locks.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { connectionHeadroomByCell } from '../placement/cell-connection-headroom.js'
import {
  type IdleRegionalRehomeCandidate,
  type IdleRehomeHostCursor,
  selectIdleRegionalRehomes
} from './idle-regional-rehome-selection.js'
import {
  previewRegionalRehomeEligibility,
  type RegionCorrectionPreview
} from './region-correction-preview.js'
import { REGIONAL_REHOME_CONCURRENT_LIMIT } from './region-correction-state.js'
import {
  disableRegionalRehomeForSafety,
  markRegionalRehomeDispatchClaimed
} from './regional-rehome-control.js'
import {
  readRegionalRehomeFleetSafety,
  regionalRehomeCellSafetyIsClean,
  regionalRehomeFleetSafetyFailure
} from './regional-rehome-fleet-safety.js'
import {
  type RegionalRehomePollGate,
  RegionalRehomePollTelemetry
} from './regional-rehome-poll-telemetry.js'
import {
  combineRegionalRehomeSafety,
  nextRegionalRehomeSqlFailuresBreach,
  type RegionalRehomeSqlFailuresBreach,
  regionalRehomeSqlFailuresSustained
} from './regional-rehome-safety.js'
import {
  type RegionalRehomeTargetDeferral,
  reserveRegionalRehomeTargetRow,
  startRegionalRehomeCandidate
} from './regional-rehome-start.js'
import { EDGE_CELL_ID } from '../../edge-relay.js'
import type { RegionalRehomeSafetySnapshot } from '../../observability/relay-observability.js'

class RegionalRehomeTargetDeferred extends Error {
  constructor() {
    super('regional_rehome_target_deferred')
  }
}

export class RegionalRehomeDispatch {
  private idleRegionalCandidateCursor: IdleRehomeHostCursor = null
  private regionalRehomeSqlFailuresBreach: RegionalRehomeSqlFailuresBreach = null
  private readonly regionalRehomePollTelemetry = new RegionalRehomePollTelemetry()

  constructor(
    private readonly context: AssignmentStoreContext,
    private readonly regionalRehomeCohortPercent: number,
    private readonly regionalRehomeDirectorRegion?: RelayRegion
  ) {}

  async selectIdleRegionalRehomeCandidates(
    processSafety?: RegionalRehomeSafetySnapshot
  ): Promise<IdleRegionalRehomeCandidate[]> {
    const now = this.context.now()
    const gated = (gate: RegionalRehomePollGate): IdleRegionalRehomeCandidate[] => {
      this.regionalRehomePollTelemetry.record({ now, gate, candidates: 0 })
      return []
    }
    if (!processSafety) return gated('process-safety-unavailable')
    if (this.regionalRehomeCohortPercent === 0) return gated('cohort-zero')
    const control = (
      await this.context.database.query(
        `SELECT enabled, not_before, preference_max_age_ms, host_cooldown_ms
       FROM relay_region_rehome_control WHERE control_id = 'global'`
      )
    )[0]
    if (!control || Number(control.enabled) !== 1 || Number(control.not_before) > now) {
      return gated('control-closed')
    }
    // Check durable global dispatch budget before joining/POSTing candidates; absent worker state means no budget spent yet.
    const worker = (
      await this.context.database.query(
        `SELECT paused_until, next_dispatch_at FROM relay_region_rehome_worker_state
       WHERE worker_id = 'global'`
      )
    )[0]
    if (worker && (Number(worker.paused_until) > now || Number(worker.next_dispatch_at) > now)) {
      return gated('budget-closed')
    }
    const fleetSafety = await readRegionalRehomeFleetSafety(
      this.context,
      this.context.database,
      now
    )
    const sqlBreach = nextRegionalRehomeSqlFailuresBreach(
      this.regionalRehomeSqlFailuresBreach,
      combineRegionalRehomeSafety(processSafety, fleetSafety).sqlFailures,
      now
    )
    this.regionalRehomeSqlFailuresBreach = sqlBreach
    // Source cells only pause on sql failures; the poll is the regular observer that latches.
    if (sqlBreach && regionalRehomeSqlFailuresSustained(sqlBreach)) {
      const event = await disableRegionalRehomeForSafety(
        this.context.database,
        now,
        'sql_failures',
        fleetSafety
      )
      if (event) console.warn(JSON.stringify({ ...event, sustainedMs: now - sqlBreach.since }))
      this.regionalRehomeSqlFailuresBreach = null
      return gated('fleet-safety')
    }
    if (regionalRehomeFleetSafetyFailure(processSafety, fleetSafety, now))
      return gated('fleet-safety')
    const startedAt = performance.now()
    const selection = await selectIdleRegionalRehomes({
      database: this.context.database,
      now,
      heartbeatTtlMs: this.context.heartbeatTtlMs,
      cohortPercent: this.regionalRehomeCohortPercent,
      preferenceMaxAgeMs: Number(control.preference_max_age_ms),
      hostCooldownMs: Number(control.host_cooldown_ms),
      cursor: this.idleRegionalCandidateCursor,
      directorRegion: this.regionalRehomeDirectorRegion,
      connectionHeadroom: await connectionHeadroomByCell(this.context, this.context.database),
      cellIsClean: regionalRehomeCellSafetyIsClean
    })
    this.idleRegionalCandidateCursor = selection.cursor
    this.regionalRehomePollTelemetry.record({
      now,
      gate: 'open',
      candidates: selection.candidates.length,
      selectionMs: performance.now() - startedAt,
      skippedOffRegionSourceCells: selection.skippedOffRegionSourceCells
    })
    // Neither side of an idle rehome may be a reserve-mode cell: the commit moves rows here.
    const reserveCells = await this.context.reserveModes.reserveModeCells()
    if (reserveCells === null) return []
    // Nor the relay edge: its hosts' data lives there and comes back only through the assign path.
    return selection.candidates.filter(
      (candidate) =>
        !reserveCells.has(candidate.sourceCellId) &&
        !reserveCells.has(candidate.targetCellId) &&
        candidate.sourceCellId !== EDGE_CELL_ID &&
        candidate.targetCellId !== EDGE_CELL_ID
    )
  }

  async commitIdleRegionalRehome(
    request: IdleRegionalRehomeRequest,
    processSafety?: RegionalRehomeSafetySnapshot,
    cohortPercent = this.regionalRehomeCohortPercent
  ): Promise<IdleRegionalRehomeCommit> {
    const prior = await reconcileIdleRegionalRehome(this.context, request)
    if (prior !== 'not-committed') return { outcome: prior }
    if (!processSafety) return { outcome: 'deferred', reason: 'director-safety-stale' }
    if (!Number.isInteger(cohortPercent) || cohortPercent <= 0 || cohortPercent > 100) {
      return { outcome: 'deferred', reason: 'cohort-closed' }
    }
    let safetyDisable: Record<string, string | number> | null = null
    // Set on every fleet-safety failure, disable or not: the pause is global
    // either way, so no later candidate in this poll can get past it.
    let safetyPaused = false
    let targetDeferral: RegionalRehomeTargetDeferral | null = null
    // Lock control→worker→host→one target cell, last; fleet-wide locking previously held all cells across ~20 cross-region round trips.
    const result = await this.context.database
      .transaction(async (transaction): Promise<IdleRegionalRehomeCommit> => {
        safetyDisable = null
        safetyPaused = false
        targetDeferral = null
        const now = this.context.now()
        // NOWAIT keeps global rate/migration/hard-cap budgets from queueing behind cross-region commits.
        const control = (
          await transaction.queryLocked(
            `SELECT * FROM relay_region_rehome_control WHERE control_id = 'global'`,
            [],
            { failIfUnavailable: true }
          )
        )[0]
        if (!control || Number(control.enabled) !== 1 || Number(control.not_before) > now) {
          return { outcome: 'deferred', reason: 'control-closed' }
        }
        await transaction.query(
          `INSERT INTO relay_region_rehome_worker_state
         (worker_id, next_dispatch_at, paused_until, consecutive_failures, updated_at)
         VALUES ('global', 0, 0, 0, ?) ON CONFLICT (worker_id) DO NOTHING`,
          [now]
        )
        const worker = (
          await transaction.queryLocked(
            `SELECT * FROM relay_region_rehome_worker_state WHERE worker_id = 'global'`,
            [],
            { failIfUnavailable: true }
          )
        )[0]!
        if (Number(worker.paused_until) > now || Number(worker.next_dispatch_at) > now) {
          return { outcome: 'deferred', reason: 'budget-closed' }
        }
        const open = (
          await transaction.query(
            `SELECT COUNT(*) AS count FROM relay_assignment_migrations
         WHERE completed_at IS NULL AND aborted_at IS NULL`
          )
        )[0]
        if (Number(open?.count ?? 0) >= REGIONAL_REHOME_CONCURRENT_LIMIT) {
          return { outcome: 'deferred', reason: 'concurrency-limit' }
        }
        const attempt = await startRegionalRehomeCandidate(this.context, transaction, {
          identity: request,
          sourceCellId: request.sourceCellId,
          assignmentEpoch: request.sourceAssignmentEpoch,
          preferenceCutoff: now - Number(control.preference_max_age_ms),
          cooldownCutoff: now - Number(control.host_cooldown_ms),
          drainGraceMs: 0,
          processSafety,
          worker,
          now,
          skips: [],
          idleRequest: request,
          cohortPercent,
          onSafetyDisabled: (event) => {
            safetyDisable = event
            safetyPaused = true
          }
        })
        if (!attempt) {
          return {
            outcome: 'deferred',
            reason: safetyPaused ? 'fleet-safety' : 'candidate-ineligible'
          }
        }
        await markRegionalRehomeDispatchClaimed(
          transaction,
          request.attemptId,
          now,
          Math.ceil(60_000 / Number(control.rate_per_minute))
        )
        await transaction.query(
          `UPDATE relay_region_rehome_attempts SET drain_receipt_at = ?, drain_outcome = 'accepted'
         WHERE attempt_id = ?`,
          [now, request.attemptId]
        )
        // Must stay the last statement: the row is held from here to COMMIT.
        const target = await reserveRegionalRehomeTargetRow(this.context, transaction, {
          identity: request,
          assignmentEpoch: attempt.assignmentEpoch,
          cellId: attempt.targetCellId,
          units: attempt.targetReservedUnits,
          now
        })
        if (target !== 'reserved') {
          targetDeferral = target
          throw new RegionalRehomeTargetDeferred()
        }
        return { outcome: 'committed' }
      })
      .catch((error: unknown): IdleRegionalRehomeCommit => {
        if (!(error instanceof RegionalRehomeTargetDeferred)) throw error
        // Rolled back whole: no attempt, migration or reservation survives, so the
        // outcome report never sees it and the director moves to its next candidate.
        console.warn(
          JSON.stringify({
            event: 'orca_relay_idle_rehome_target_deferred',
            attemptId: request.attemptId,
            targetCellId: request.targetCellId,
            cause: targetDeferral
          })
        )
        return { outcome: 'deferred', reason: 'candidate-ineligible' }
      })
    if (safetyDisable) console.warn(JSON.stringify(safetyDisable))
    return result
  }

  async previewRegionalRehomeEligibility(
    processSafety?: RegionalRehomeSafetySnapshot
  ): Promise<RegionCorrectionPreview> {
    const now = this.context.now()
    const fleetSafety = await readRegionalRehomeFleetSafety(
      this.context,
      this.context.database,
      now
    )
    return previewRegionalRehomeEligibility({
      database: this.context.database,
      now,
      heartbeatTtlMs: this.context.heartbeatTtlMs,
      cohortPercent: this.regionalRehomeCohortPercent,
      globalSafetyFailure: processSafety
        ? regionalRehomeFleetSafetyFailure(processSafety, fleetSafety, now)
        : 'process-safety-unavailable',
      directorRegion: this.regionalRehomeDirectorRegion,
      connectionHeadroom: await connectionHeadroomByCell(this.context, this.context.database),
      cellIsClean: regionalRehomeCellSafetyIsClean
    })
  }
}

export async function reconcileIdleRegionalRehome(
  context: AssignmentStoreContext,
  request: IdleRegionalRehomeRequest
): Promise<'committed' | 'not-committed' | 'stale'> {
  return context.database.transaction(async (transaction) => {
    // Absence is definitive only after the same assignment lock as commit/activation.
    const assignment = await assignmentRow(transaction, request)
    const attempt = (
      await transaction.queryLocked(
        `SELECT * FROM relay_region_rehome_attempts WHERE attempt_id = ?`,
        [request.attemptId]
      )
    )[0]
    if (attempt) {
      return attempt.user_id === request.userId &&
        attempt.relay_host_id === request.relayHostId &&
        attempt.source_cell_id === request.sourceCellId &&
        attempt.source_cell_incarnation === request.sourceCellIncarnation &&
        Number(attempt.previous_epoch) === request.sourceAssignmentEpoch &&
        Number(attempt.source_generation) === request.sourceGeneration &&
        attempt.target_cell_id === request.targetCellId &&
        attempt.aborted_at == null
        ? 'committed'
        : 'stale'
    }
    if (
      !assignment ||
      assignment.cell_id !== request.sourceCellId ||
      Number(assignment.assignment_epoch) !== request.sourceAssignmentEpoch
    )
      return 'stale'
    const control = (
      await transaction.query(
        `SELECT capability.generation, capability.cell_incarnation
         FROM relay_control_capabilities capability
         JOIN relay_assignment_activity_leases lease
           ON lease.user_id = capability.user_id AND lease.relay_host_id = capability.relay_host_id
          AND lease.activity_id = capability.activity_id
         WHERE capability.user_id = ? AND capability.relay_host_id = ?
           AND capability.cell_id = ? AND capability.assignment_epoch = ?
           AND lease.activity_kind = 'control' AND lease.expires_at > ?
         ORDER BY capability.generation DESC LIMIT 1`,
        [
          request.userId,
          request.relayHostId,
          request.sourceCellId,
          request.sourceAssignmentEpoch,
          context.now()
        ]
      )
    )[0]
    return control &&
      Number(control.generation) === request.sourceGeneration &&
      control.cell_incarnation === request.sourceCellIncarnation
      ? 'not-committed'
      : 'stale'
  })
}
