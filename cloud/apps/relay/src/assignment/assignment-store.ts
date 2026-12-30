import type {
  IdleRegionalRehomeCommit,
  IdleRegionalRehomeRequest
} from '@orca-cloud/relay-contract/idle-regional-rehome'
import type {
  RegionCorrectionRequest,
  RegionCorrectionResponse
} from '@orca-cloud/relay-contract/region-correction'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { releaseExpiredActivity, releaseExpiredActivityLeases } from './activity/activity-expiry.js'
import type { AssignmentActivityKind } from './activity/activity-lease-rows.js'
import {
  acquireActivity,
  changeActivity,
  releaseActivity
} from './activity/assignment-activities.js'
import { commitCellReservationDelta } from './activity/cell-reservation-units.js'
import {
  activateControl,
  activateControlDeferringCell,
  type ControlActivationInput
} from './activity/control-activation.js'
import { AssignmentIdentityQueue } from './assignment-identity-queue.js'
import type { CellInventoryLockMode } from './assignment-locks.js'
import {
  hostWhereabouts,
  type HostWhereaboutsRow,
  resolve,
  verifyCellAssignment
} from './assignment-lookups.js'
import type { AssignmentStoreContext } from './assignment-store-context.js'
import type {
  AssignedRelayAssignment,
  AssignmentIdentity,
  AssignOptions,
  RelayAssignment,
  ResolvedRelayAssignment
} from './assignment-types.js'
import type { CellDrainAttempt } from './migrations/cell-drain-attempt-rows.js'
import {
  prepareCellDrainAttempt,
  prepareCellDrainRecovery,
  proveCellDrainNotDelivered,
  recordCellDrainApplicationReceipt
} from './migrations/cell-drain-attempts.js'
import { beginCellDrainSend } from './migrations/cell-drain-send.js'
import { supersedeRegisteredCellEvacuations } from './migrations/cell-evacuation-supersession.js'
import {
  completeEvacuationFromDeadSource,
  type DeadSourceCompletionResult
} from './migrations/dead-source-completion.js'
import { completeEvacuation, completeReadyEvacuations } from './migrations/evacuation-completion.js'
import { abortExpiredEvacuations } from './migrations/evacuation-expiry.js'
import {
  type CellEvacuationCapacity,
  cellEvacuationCapacity,
  startActiveCellEvacuations,
  startEvacuation
} from './migrations/evacuation-start.js'
import { type CellEvacuationStatus, cellEvacuationStatus } from './migrations/evacuation-status.js'
import {
  type RegisteredEvacuationSupersessionInput,
  supersedeRegisteredEvacuation
} from './migrations/evacuation-supersession.js'
import type { RelayAssignmentMigration } from './migrations/migration-checks.js'
import { markMigrationTargetRegistered } from './migrations/migration-target-registration.js'
import { AssignmentPlacement } from './placement/assignment-placement.js'
import { evacuateDeadCells } from './placement/dead-cell-evacuation.js'
import { rebalanceDormant } from './placement/dormant-rebalance.js'
import { releaseExpiredRegionPreferences } from './placement/region-preferences.js'
import type { IdleRegionalRehomeCandidate } from './regional-rehome/idle-regional-rehome-selection.js'
import { readRegionCorrectionOutcomes } from './regional-rehome/region-correction-outcomes.js'
import type { RegionCorrectionPreview } from './regional-rehome/region-correction-preview.js'
import {
  exchangeRegionCorrection,
  previewRegionCorrection
} from './regional-rehome/region-correction-state.js'
import {
  completeReadyRegionalRehomes,
  reapRegionalRehomeAttempts
} from './regional-rehome/regional-rehome-completion.js'
import {
  applyRegionalRehomeControl,
  disableRegionalRehomeControl,
  inspectRegionalRehomeControl,
  type RegionalRehomeControl,
  regionRehomeSwitch
} from './regional-rehome/regional-rehome-control.js'
import { RegionalRehomeDispatch } from './regional-rehome/regional-rehome-dispatch.js'
import {
  type RegionalRehomeFleetSafety,
  regionalRehomeFleetSafety
} from './regional-rehome/regional-rehome-fleet-safety.js'
import { refreshRegionalRehomeLeases } from './regional-rehome/regional-rehome-lease-refresh.js'
import { RegionalRehomeQuarantine } from './regional-rehome/regional-rehome-quarantine.js'
import { reconcileIdleRegionalRehome } from './regional-rehome/regional-rehome-reconcile.js'
import {
  abortExpiredRegionalRehomes,
  abortUnarrivedRegionalRehomes
} from './regional-rehome/regional-rehome-rollback.js'
import type { PlacementLoadBand } from './reserve-placement/placement-load-band.js'
import {
  type MigrationCellRegistration,
  RelayMigrationCellRegistrar
} from '../cell/admission/cell-admission-migration-registration.js'
import type { CellAdmissionMembership } from '../cell/admission/cell-admission-membership.js'
import {
  type CellAdmissionSelectorInspection,
  type CellAdmissionState,
  RelayCellAdmissionSelector
} from '../cell/admission/cell-admission-selector.js'
import {
  configureCell,
  reconcileCells,
  reconcileCellsAtStartup,
  setCellAdmissionState,
  setCellEnabled
} from '../cell/admission/cell-registry.js'
import { regionCatalog, type RelayRegionCatalogEntry, seatFeedCells } from '../cell/cell-catalog.js'
import {
  type CellDeploymentStatus,
  cellDeploymentStatus,
  type ReserveAwareCellDeploymentStatus,
  reserveAwareCellDeploymentStatus
} from '../cell/cell-deployment-status.js'
import {
  type CellHeartbeat,
  type CellRegionalRehomeStatus,
  recordCellHeartbeat,
  recordCellRegionalRehomeStatus
} from '../cell/cell-heartbeats.js'
import type {
  CellFenceApplyInvocation,
  CellFenceAttempt,
  CellFenceAttemptEvidence
} from '../cell/fences/cell-fence-attempt-rows.js'
import {
  abortCellFenceAttempt,
  bindCellFencePlanGeneration,
  latestCellFenceAttempt,
  prepareCellFenceAttempt,
  recordCellFenceOperation,
  startCellFenceApply
} from '../cell/fences/cell-fence-attempts.js'
import { attestCellFenceAttempt } from '../cell/fences/cell-fence-attestation.js'
import {
  adoptLegacyCellFence,
  attestCellFence,
  commitLegacyCellFenceAdoption
} from '../cell/fences/cell-fences.js'
import { claimDeadManTripSlot } from '../cell/reservations/cell-dead-man-trip-slot.js'
import { CellReserveModes } from '../cell/reservations/cell-reserve-modes.js'
import type { DeadCellVerdict } from '../cell/seats/cell-poll-reachability.js'
import type { SeatFeedCell } from '../cell/seats/shadow-seat-poller.js'
import type { RelayCellConfig } from '../config.js'
import type {
  ControlRenewalOutcome,
  ControlRenewalRequest
} from '../control-leases/control-renewal-statement.js'
import { ControlRenewals } from '../control-leases/control-renewals.js'
import { HeapWindowReaper } from '../credentials/heap-window-reaper.js'
import type { RelayDatabase } from '../database/database.js'
import type { RegionalRehomeSafetySnapshot } from '../observability/relay-runtime-observer.js'

type RelayAssignmentStoreOptions = {
  regionalRehomeCohortPercent?: number
  // Rehome selection only uses source cells in this region; see `rehomeSourceRegionAllowed`.
  regionalRehomeDirectorRegion?: RelayRegion
  requireLiveCells?: boolean
  heartbeatTtlMs?: number
  // Absent keeps the strict least-loaded pick (tests that assert exact cells).
  placementLoadBand?: PlacementLoadBand
  recordControlRenewal?: (durationMs: number, outcome: ControlRenewalOutcome) => void
  // This director's seat-feed polls to the cell (see cell-poll-reachability); null while answered.
  deadCellVerdict?: (cellId: string, now: number) => DeadCellVerdict | null
}

// Readers ignore released reservations, but host locks still include them; one-day retention is forensic margin.
export const RELEASED_CONTROL_RESERVATION_RETENTION_MS = 24 * 60 * 60 * 1_000

// Bound each statement to a few hundred rows; ~9 ticks/min permits ~5M rows/day and empty scans read ~1MB/tick.
const RELEASED_CONTROL_RESERVATION_REAP_BUDGET = {
  pagesPerStatement: 16,
  maxPagesPerTick: 128,
  maxRowsPerTick: 400,
  budgetMs: 250
}

export class RelayAssignmentStore {
  private readonly context: AssignmentStoreContext
  private readonly placement: AssignmentPlacement
  private readonly renewals: ControlRenewals
  private readonly rehomeDispatch: RegionalRehomeDispatch
  private readonly rehomeQuarantine = new RegionalRehomeQuarantine()
  private readonly admissionSelector: RelayCellAdmissionSelector
  private readonly migrationCellRegistrar: RelayMigrationCellRegistrar
  private readonly releasedReservationReaper = new HeapWindowReaper(
    'relay_control_connection_reservations',
    `state = 'released' AND released_at <= ?`,
    RELEASED_CONTROL_RESERVATION_REAP_BUDGET
  )

  constructor(
    private readonly database: RelayDatabase,
    private readonly now: () => number = Date.now,
    options: RelayAssignmentStoreOptions = {}
  ) {
    const cohortPercent = options.regionalRehomeCohortPercent ?? 0
    if (!Number.isInteger(cohortPercent) || cohortPercent < 0 || cohortPercent > 100) {
      throw new Error('invalid_regional_rehome_cohort')
    }
    const requireLiveCells = options.requireLiveCells ?? false
    const heartbeatTtlMs = options.heartbeatTtlMs ?? 45_000
    this.context = {
      database,
      now,
      requireLiveCells,
      heartbeatTtlMs,
      placementLoadBand: options.placementLoadBand,
      deadCellVerdict: options.deadCellVerdict,
      activityQueue: new AssignmentIdentityQueue(),
      reserveModes: new CellReserveModes(database, now, requireLiveCells, heartbeatTtlMs)
    }
    this.placement = new AssignmentPlacement(this.context)
    this.renewals = new ControlRenewals(this.context, options.recordControlRenewal)
    this.rehomeDispatch = new RegionalRehomeDispatch(
      this.context,
      cohortPercent,
      options.regionalRehomeDirectorRegion
    )
    this.admissionSelector = new RelayCellAdmissionSelector(database, now)
    this.migrationCellRegistrar = new RelayMigrationCellRegistrar(database, now)
  }

  reserveModeCells(database?: Pick<RelayDatabase, 'query'>): Promise<ReadonlySet<string> | null> {
    return this.context.reserveModes.reserveModeCells(database)
  }

  recordCellAdmitEffective(input: {
    cellId: string
    cellIncarnation: string
    mode: 'db' | 'reserve'
  }): Promise<void> {
    return this.context.reserveModes.recordCellAdmitEffective(input)
  }

  async claimDeadManTripSlot(input: {
    cellId: string
    cellIncarnation: string
    slots: number
  }): Promise<boolean> {
    return await claimDeadManTripSlot(this.database, { ...input, now: this.now() })
  }

  cellHeartbeatFresh(cellId: string): Promise<boolean> {
    return this.context.reserveModes.cellHeartbeatFresh(cellId)
  }

  cellAdmitMode(
    cellId: string
  ): Promise<{ admitMode: 'db' | 'reserve'; updatedAt: number | null }> {
    return this.context.reserveModes.cellAdmitMode(cellId)
  }

  setCellAdmitMode(cellId: string, admitMode: 'db' | 'reserve'): Promise<void> {
    return this.context.reserveModes.setCellAdmitMode(cellId, admitMode)
  }

  reconcileCells(cells: RelayCellConfig[], disableMissing?: boolean): Promise<void> {
    return reconcileCells(this.context, cells, disableMissing)
  }

  reconcileCellsAtStartup(cells: RelayCellConfig[]): Promise<void> {
    return reconcileCellsAtStartup(this.context, cells)
  }

  assign(
    identity: AssignmentIdentity,
    preferredRegion?: RelayRegion,
    placementRegion?: RelayRegion,
    lockMode?: CellInventoryLockMode,
    step5?: AssignOptions
  ): Promise<AssignedRelayAssignment> {
    return this.placement.assign(identity, preferredRegion, placementRegion, lockMode, step5)
  }

  resolve(
    identity: AssignmentIdentity,
    options?: { classifyHomeRollIsolation?: boolean }
  ): Promise<ResolvedRelayAssignment | null> {
    return resolve(this.context, identity, options)
  }

  setCellEnabled(cellId: string, enabled: boolean): Promise<void> {
    return setCellEnabled(this.context, cellId, enabled)
  }

  setCellAdmissionState(cellId: string, state: CellAdmissionState): Promise<void> {
    return setCellAdmissionState(this.context, cellId, state)
  }

  async applyCellAdmissionSelector(input: {
    attemptId: string
    expectedGeneration: number
    expectedMembershipSha256?: string
    membership: CellAdmissionMembership
    rollIsolatedCells?: string[]
  }): Promise<{
    changed: boolean
    selector: {
      generation: number
      attemptId: string | null
      membership: CellAdmissionMembership
    }
  }> {
    return await this.admissionSelector.apply(input)
  }

  async inspectCellAdmissionSelector(attemptId?: string): Promise<CellAdmissionSelectorInspection> {
    return await this.admissionSelector.inspect(attemptId)
  }

  async addMigrationCells(input: {
    attemptId: string
    expectedGeneration: number
    cells: MigrationCellRegistration[]
  }): Promise<{
    changed: boolean
    selector: {
      generation: number
      attemptId: string | null
      membership: CellAdmissionMembership
    }
  }> {
    return await this.migrationCellRegistrar.add(input)
  }

  recordCellHeartbeat(input: CellHeartbeat): Promise<void> {
    return recordCellHeartbeat(this.context, input)
  }

  recordCellRegionalRehomeStatus(input: CellRegionalRehomeStatus): Promise<void> {
    return recordCellRegionalRehomeStatus(this.context, input)
  }

  attestCellFence(cellId: string, cellIncarnation: string): Promise<number> {
    return attestCellFence(this.context, cellId, cellIncarnation)
  }

  adoptLegacyCellFence(cellId: string, cellIncarnation: string): Promise<number> {
    return adoptLegacyCellFence(this.context, cellId, cellIncarnation)
  }

  commitLegacyCellFenceAdoption(cellId: string, cellIncarnation: string): Promise<void> {
    return commitLegacyCellFenceAdoption(this.context, cellId, cellIncarnation)
  }

  prepareCellFenceAttempt(input: CellFenceAttemptEvidence): Promise<CellFenceAttempt> {
    return prepareCellFenceAttempt(this.context, input)
  }

  bindCellFencePlanGeneration(
    input: CellFenceAttemptEvidence,
    planObjectGeneration: string
  ): Promise<CellFenceAttempt> {
    return bindCellFencePlanGeneration(this.context, input, planObjectGeneration)
  }

  startCellFenceApply(
    input: CellFenceAttemptEvidence,
    invocationId: string,
    requestReason: string
  ): Promise<{ attempt: CellFenceAttempt; invocation: CellFenceApplyInvocation }> {
    return startCellFenceApply(this.context, input, invocationId, requestReason)
  }

  recordCellFenceOperation(
    input: CellFenceAttemptEvidence,
    invocationId: string,
    requestReason: string,
    gceOperation: string
  ): Promise<{ attempt: CellFenceAttempt; invocation: CellFenceApplyInvocation }> {
    return recordCellFenceOperation(this.context, input, invocationId, requestReason, gceOperation)
  }

  cellFenceAttempt(cellId: string): Promise<CellFenceAttempt | null> {
    return latestCellFenceAttempt(this.context, cellId)
  }

  abortCellFenceAttempt(input: CellFenceAttemptEvidence): Promise<CellFenceAttempt> {
    return abortCellFenceAttempt(this.context, input)
  }

  attestCellFenceAttempt(
    input: CellFenceAttemptEvidence,
    gceOperation: string
  ): Promise<{ expiresAt: number; attempt: CellFenceAttempt }> {
    return attestCellFenceAttempt(this.context, input, gceOperation)
  }

  prepareCellDrainAttempt(input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
    traceValue: string
    plannedGraceMs: number
  }): Promise<CellDrainAttempt & { shouldSend: false }> {
    return prepareCellDrainAttempt(this.context, input)
  }

  beginCellDrainSend(input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
  }): Promise<CellDrainAttempt & { shouldSend: boolean }> {
    return beginCellDrainSend(this.context, input)
  }

  recordCellDrainApplicationReceipt(input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
    traceValue: string
    backendStatus: number
    backendInstance?: string
  }): Promise<CellDrainAttempt> {
    return recordCellDrainApplicationReceipt(this.context, input)
  }

  proveCellDrainNotDelivered(input: {
    attemptId: string
    cellId: string
    cellIncarnation: string
  }): Promise<CellDrainAttempt> {
    return proveCellDrainNotDelivered(this.context, input)
  }

  prepareCellDrainRecovery(input: {
    attemptId?: string
    cellId: string
    cellIncarnation: string
  }): Promise<{
    shouldSend: boolean
    retryAfter: number
    preparedAttempt?: CellDrainAttempt
  }> {
    return prepareCellDrainRecovery(this.context, input)
  }

  evacuateDeadCells(limit?: number): Promise<number> {
    return evacuateDeadCells(this.context, this.placement, limit)
  }

  configureCell(cell: RelayCellConfig, admission: boolean | CellAdmissionState): Promise<void> {
    return configureCell(this.context, cell, admission)
  }

  startActiveCellEvacuations(
    sourceCellId: string,
    targetCellId: string,
    limit: number
  ): Promise<number> {
    return startActiveCellEvacuations(this.context, sourceCellId, targetCellId, limit)
  }

  cellEvacuationCapacity(
    sourceCellId: string,
    targetCellId: string
  ): Promise<CellEvacuationCapacity> {
    return cellEvacuationCapacity(this.context, sourceCellId, targetCellId)
  }

  cellEvacuationStatus(
    sourceCellId: string,
    targetCellId: string,
    completeReady: boolean
  ): Promise<CellEvacuationStatus> {
    return cellEvacuationStatus(this.context, sourceCellId, targetCellId, completeReady)
  }

  completeReadyEvacuations(limit?: number): Promise<number> {
    return completeReadyEvacuations(this.context, limit)
  }

  cellDeploymentStatus(cellId: string): Promise<CellDeploymentStatus> {
    return cellDeploymentStatus(this.context, cellId)
  }

  reserveAwareCellDeploymentStatus(cellId: string): Promise<ReserveAwareCellDeploymentStatus> {
    return reserveAwareCellDeploymentStatus(this.context, cellId)
  }

  verifyCellAssignment(
    input: AssignmentIdentity & {
      cellId: string
      assignmentEpoch: number
      allowUnassignedBootstrap?: boolean
    }
  ): Promise<boolean> {
    return verifyCellAssignment(this.context, input)
  }

  changeActivity(
    identity: AssignmentIdentity,
    kind: AssignmentActivityKind,
    delta: 1 | -1
  ): Promise<void> {
    return changeActivity(this.context, identity, kind, delta)
  }

  acquireActivity(
    identity: AssignmentIdentity,
    input: {
      activityId: string
      kind: AssignmentActivityKind
      cellId: string
      expiresAt?: number
    }
  ): Promise<void> {
    return acquireActivity(this.context, identity, input)
  }

  async exchangeRegionCorrection(
    identity: AssignmentIdentity,
    request: RegionCorrectionRequest,
    assignmentEpoch: number
  ): Promise<RegionCorrectionResponse> {
    return exchangeRegionCorrection(this.database, identity, request, assignmentEpoch, this.now())
  }

  async regionCorrectionOutcomes() {
    return readRegionCorrectionOutcomes(this.database, this.now())
  }

  async previewRegionCorrection(): Promise<Record<string, number>> {
    return previewRegionCorrection(this.database, this.now())
  }

  regionRehomeSwitch(): Promise<{ enabled: boolean; notBefore: number } | null> {
    return regionRehomeSwitch(this.context)
  }

  selectIdleRegionalRehomeCandidates(
    processSafety?: RegionalRehomeSafetySnapshot
  ): Promise<IdleRegionalRehomeCandidate[]> {
    return this.rehomeDispatch.selectIdleRegionalRehomeCandidates(processSafety)
  }

  commitIdleRegionalRehome(
    request: IdleRegionalRehomeRequest,
    processSafety?: RegionalRehomeSafetySnapshot,
    cohortPercent?: number
  ): Promise<IdleRegionalRehomeCommit> {
    return this.rehomeDispatch.commitIdleRegionalRehome(request, processSafety, cohortPercent)
  }

  reconcileIdleRegionalRehome(
    request: IdleRegionalRehomeRequest
  ): Promise<'committed' | 'not-committed' | 'stale'> {
    return reconcileIdleRegionalRehome(this.context, request)
  }

  previewRegionalRehomeEligibility(
    processSafety?: RegionalRehomeSafetySnapshot
  ): Promise<RegionCorrectionPreview> {
    return this.rehomeDispatch.previewRegionalRehomeEligibility(processSafety)
  }

  renewControlActivity(
    identity: AssignmentIdentity,
    input: { activityId: string; cellId: string; expiresAt: number }
  ): Promise<void> {
    return this.renewals.renewControlActivity(identity, input)
  }

  renewControlActivities(rows: readonly ControlRenewalRequest[]): Promise<ControlRenewalOutcome[]> {
    return this.renewals.renewControlActivities(rows)
  }

  releaseActivity(identity: AssignmentIdentity, activityId: string): Promise<boolean> {
    return releaseActivity(this.context, identity, activityId)
  }

  activateControl(identity: AssignmentIdentity, input: ControlActivationInput): Promise<string> {
    return activateControl(this.context, identity, input)
  }

  activateControlDeferringCell(
    identity: AssignmentIdentity,
    input: ControlActivationInput
  ): Promise<{ activityId: string; reservationDelta: number }> {
    return activateControlDeferringCell(this.context, identity, input)
  }

  commitCellReservationDelta(cellId: string, delta: number): Promise<void> {
    return commitCellReservationDelta(this.context, cellId, delta)
  }

  startEvacuation(
    identity: AssignmentIdentity,
    targetCellId: string
  ): Promise<RelayAssignmentMigration>
  startEvacuation(
    identity: AssignmentIdentity,
    targetCellId: string,
    expectedSourceCellId: string
  ): Promise<RelayAssignmentMigration | null>
  startEvacuation(
    identity: AssignmentIdentity,
    targetCellId: string,
    expectedSourceCellId?: string
  ): Promise<RelayAssignmentMigration | null> {
    return expectedSourceCellId === undefined
      ? startEvacuation(this.context, identity, targetCellId)
      : startEvacuation(this.context, identity, targetCellId, expectedSourceCellId)
  }

  markMigrationTargetRegistered(
    identity: AssignmentIdentity,
    input: { cellId: string; assignmentEpoch: number }
  ): Promise<boolean> {
    return markMigrationTargetRegistered(this.context, identity, input)
  }

  completeEvacuationFromDeadSource(
    identity: AssignmentIdentity,
    input: {
      assignmentEpoch: number
      sourceCellId: string
      targetCellId: string
    }
  ): Promise<DeadSourceCompletionResult> {
    return completeEvacuationFromDeadSource(this.context, identity, input)
  }

  supersedeRegisteredEvacuation(
    identity: AssignmentIdentity,
    input: RegisteredEvacuationSupersessionInput,
    preservedActivityCellIds?: readonly string[]
  ): Promise<RelayAssignmentMigration> {
    return supersedeRegisteredEvacuation(this.context, identity, input, preservedActivityCellIds)
  }

  supersedeRegisteredCellEvacuations(
    sourceCellId: string,
    currentTargetCellId: string,
    replacementTargetCellId: string,
    limit: number
  ): Promise<number> {
    return supersedeRegisteredCellEvacuations(
      this.context,
      sourceCellId,
      currentTargetCellId,
      replacementTargetCellId,
      limit
    )
  }

  completeEvacuation(identity: AssignmentIdentity, assignmentEpoch: number): Promise<void> {
    return completeEvacuation(this.context, identity, assignmentEpoch)
  }

  rebalanceDormant(identity: AssignmentIdentity, targetCellId: string): Promise<RelayAssignment> {
    return rebalanceDormant(this.context, identity, targetCellId)
  }

  inspectRegionalRehomeControl(): Promise<RegionalRehomeControl> {
    return inspectRegionalRehomeControl(this.context)
  }

  applyRegionalRehomeControl(input: {
    expectedGeneration: number
    enabled: boolean
    notBefore: number
    ratePerMinute: number
    preferenceMaxAgeMs: number
    hostCooldownMs: number
    drainGraceMs: number
  }): Promise<RegionalRehomeControl> {
    return applyRegionalRehomeControl(this.context, input)
  }

  disableRegionalRehomeControl(): Promise<boolean> {
    return disableRegionalRehomeControl(this.context)
  }

  regionalRehomeFleetSafety(): Promise<RegionalRehomeFleetSafety> {
    return regionalRehomeFleetSafety(this.context)
  }

  completeReadyRegionalRehomes(limit?: number): Promise<number> {
    return completeReadyRegionalRehomes(this.context, this.rehomeQuarantine, limit)
  }

  refreshRegionalRehomeLeases(limit?: number): Promise<number> {
    return refreshRegionalRehomeLeases(this.context, this.rehomeQuarantine, limit)
  }

  reapRegionalRehomeAttempts(): Promise<number> {
    return reapRegionalRehomeAttempts(this.context)
  }

  abortUnarrivedRegionalRehomes(limit?: number): Promise<number> {
    return abortUnarrivedRegionalRehomes(this.context, this.rehomeQuarantine, limit)
  }

  abortExpiredRegionalRehomes(limit?: number): Promise<number> {
    return abortExpiredRegionalRehomes(this.context, this.rehomeQuarantine, limit)
  }

  abortExpiredEvacuations(): Promise<number> {
    return abortExpiredEvacuations(this.context)
  }

  async pruneReleasedControlReservations(): Promise<number> {
    return await this.releasedReservationReaper.reap(this.database, [
      this.now() - RELEASED_CONTROL_RESERVATION_RETENTION_MS
    ])
  }

  releaseExpiredActivityLeases(): Promise<number> {
    return releaseExpiredActivityLeases(this.context)
  }

  releaseExpiredActivity(): Promise<number> {
    return releaseExpiredActivity(this.context)
  }

  releaseExpiredRegionPreferences(): Promise<number> {
    return releaseExpiredRegionPreferences(this.context)
  }

  seatFeedCells(): Promise<SeatFeedCell[]> {
    return seatFeedCells(this.context)
  }

  hostWhereabouts(identity: AssignmentIdentity): Promise<HostWhereaboutsRow | null> {
    return hostWhereabouts(this.context, identity)
  }

  regionCatalog(): Promise<RelayRegionCatalogEntry[]> {
    return regionCatalog(this.context)
  }
}
