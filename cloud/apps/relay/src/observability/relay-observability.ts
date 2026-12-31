import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { ControlRenewalFlush } from '../control-leases/control-renewal-batch.js'
import type { ControlRenewalOutcome } from '../control-leases/control-renewal-statement.js'
import type { StickySlotSample } from '../database/sticky-slot-statements.js'
import type {
  RelayReadinessGraceEvent,
  RelayReadinessObservation
} from '../process-lifecycle/relay-readiness.js'
import { keepInReservoir, latencySummary, percentile, roundMs } from './latency-samples.js'
import { RELAY_FIX_LEVEL } from './relay-fix-level.js'
import { emptyDeltas, PRE_AUTH_BUCKET_BOUNDS_MS } from './relay-metric-deltas.js'
import {
  lockWaiters,
  preAuthLatencyFields,
  regionCounterFields,
  stickySlotFields
} from './relay-metric-fields.js'
import {
  RELAY_CLIENT_ACCEPT_TIMED_STAGES,
  type AssignmentAdmissionLane,
  type AssignmentAdmissionOutcome,
  type AssignmentUnavailableCause,
  type DatabaseLockWaitSample,
  type HostPreAuthOutcome,
  type HostPreAuthPath,
  type RegionalRehomeRuntimeSafety,
  type RelayClientAcceptSample,
  type RelayClientAcceptStage,
  type RelayClientAcceptTimedStage,
  type RelayProcessCounts,
  type RelayRuntimeObserver
} from './relay-runtime-observer.js'
import { type SandboxTcpCounters, sandboxTcpCounterDeltas } from './sandbox-tcp-counters.js'

// Left out of assignNonDrain503sDelta: the drain schedules these 503s.
const DRAIN_503_CAUSES: ReadonlySet<string> = new Set<AssignmentUnavailableCause>([
  'drain-return-deferred',
  'reserve-paced-drained'
])

// Cap per-window connection tracking because pool replacements can otherwise grow log lines without bound.
export const STICKY_CONNECTION_LIMIT = 64

export const STICKY_STATEMENT_RESERVOIR_LIMIT = 1024

// Host-driven pong frequency needs a bounded reservoir to cap flood memory and keep unbiased percentiles.
export const CONTROL_RTT_RESERVOIR_LIMIT = 1024

// Per path and outcome; a reconnect burst can put thousands of hellos in one window.
export const PRE_AUTH_RESERVOIR_LIMIT = 1024

type MetricWriter = (entry: Record<string, unknown>) => void

export class RelayObservability implements RelayRuntimeObserver {
  private readonly eventLoop = monitorEventLoopDelay({ resolution: 20 })
  private deltas = emptyDeltas()
  private timer: ReturnType<typeof setInterval> | null = null
  private lastFlushAt = 0
  private instanceZone: string | undefined
  private readTcpCounters: (() => SandboxTcpCounters | undefined) | undefined
  private lastTcpCounters: SandboxTcpCounters | undefined
  private lastFlushedSafety = {
    sqlFailures: 0,
    reconnects: 0,
    controlActivityRecoveryFailures: 0
  }

  constructor(
    private readonly identity: { role: string; cellId: string; region: RelayRegion },
    private readonly write: MetricWriter = (entry) => console.log(JSON.stringify(entry))
  ) {}

  setInstanceZone(zone: string | undefined): void {
    this.instanceZone = zone
  }

  // TCP retransmits per window, to tell a lossy network path from a slow server.
  setTcpCounterReader(read: () => SandboxTcpCounters | undefined): void {
    this.readTcpCounters = read
    this.lastTcpCounters = read()
  }

  private tcpCounterFields(): Record<string, number> {
    const current = this.readTcpCounters?.()
    const previous = this.lastTcpCounters
    this.lastTcpCounters = current
    return (current && previous && sandboxTcpCounterDeltas(previous, current)) || {}
  }

  recordAuth(success: boolean): void {
    if (success) {
      this.deltas.authSuccesses++
    } else {
      this.deltas.authFailures++
    }
  }

  recordForwardedBytes(bytes: number): void {
    this.deltas.forwardedBytes += bytes
  }

  recordHttp(durationMs: number): void {
    this.deltas.httpLatencyMsMax = Math.max(this.deltas.httpLatencyMsMax, durationMs)
  }

  recordReconnect(): void {
    this.deltas.reconnects++
  }

  recordHostHelloShed(): void {
    this.deltas.hostHellosShed++
  }

  recordAssignmentAdmission(outcome: AssignmentAdmissionOutcome): void {
    if (outcome === 'sticky') {
      this.deltas.stickyAssignments++
    } else if (outcome === 'sticky-rejected') {
      this.deltas.stickyAssignmentRejections++
    } else if (outcome === 'placement') {
      this.deltas.placementAssignments++
    } else if (outcome === 'drain-return') {
      this.deltas.drainReturnAssignments++
    } else if (outcome === 'drain-return-deferred') {
      this.deltas.drainReturnDeferrals++
    } else {
      this.deltas.placementAssignmentRejections++
    }
  }

  recordAssignmentRejectionReason(lane: AssignmentAdmissionLane, reason: string): void {
    const counts =
      lane === 'sticky'
        ? this.deltas.stickyRejectionsByReason
        : lane === 'drain-return'
          ? this.deltas.drainReturnRejectionsByReason
          : this.deltas.placementRejectionsByReason
    counts[reason] = (counts[reason] ?? 0) + 1
  }

  recordDrainReturnRetryAfter(seconds: number): void {
    this.deltas.drainReturnRetryAfterSecondsMax = Math.max(
      this.deltas.drainReturnRetryAfterSecondsMax,
      seconds
    )
    this.deltas.drainReturnRetryAfterSecondsSum += seconds
  }

  recordAdmissionServiceMs(lane: 'sticky' | 'drain-return', durationMs: number): void {
    if (lane === 'sticky') {
      this.deltas.stickyServiceMs.push(durationMs)
    } else {
      this.deltas.drainReturnServiceMs.push(durationMs)
    }
  }

  recordStickySlot(sample: StickySlotSample): void {
    const deltas = this.deltas
    deltas.stickySlotQueueWaitMs.push(sample.queueWaitMs)
    deltas.stickySlotPoolWaitMs.push(sample.poolWaitMs)
    deltas.stickySlotSqlMs.push(sample.sqlMs)
    deltas.stickySlotStatements.push(sample.statements)
    for (const [connectionId, samplesMs] of sample.statementMsByConnection) {
      for (const durationMs of samplesMs) {
        keepInReservoir(
          deltas.stickyStatementMs,
          deltas.stickyStatementsObserved++,
          durationMs,
          STICKY_STATEMENT_RESERVOIR_LIMIT
        )
      }
      let connection = deltas.stickySlotByConnection.get(connectionId)
      if (!connection) {
        if (deltas.stickySlotByConnection.size >= STICKY_CONNECTION_LIMIT) {
          deltas.stickySlotConnectionSamplesDropped++
          continue
        }
        connection = { requests: 0, statements: 0, maxMs: 0, samplesMs: [] }
        deltas.stickySlotByConnection.set(connectionId, connection)
      }
      connection.requests++
      for (const durationMs of samplesMs) {
        const observedBefore = connection.statements++
        connection.maxMs = Math.max(connection.maxMs, durationMs)
        keepInReservoir(
          connection.samplesMs,
          observedBefore,
          durationMs,
          STICKY_STATEMENT_RESERVOIR_LIMIT
        )
      }
    }
  }

  recordAssignmentUnavailable(cause: AssignmentUnavailableCause): void {
    increment(this.deltas.assign503sByCause, cause)
  }

  recordDatabaseLockWaitSample(sample: DatabaseLockWaitSample): void {
    this.deltas.dbLockWaitSamples++
    for (const row of sample) {
      const key = `${row.waiterRole}:${row.table}:${row.holderRole}`
      this.deltas.dbLockWaitersByKey[key] = (this.deltas.dbLockWaitersByKey[key] ?? 0) + row.waiters
    }
  }

  recordRegionRequest(region: RelayRegion | undefined): void {
    increment(this.deltas.requestedRegions, region ?? 'unhinted')
  }

  recordRegionSelection(input: {
    targetRegion: RelayRegion
    selectedRegion?: RelayRegion
    fallback: boolean
  }): void {
    if (input.selectedRegion) {
      increment(this.deltas.selectedRegions, input.selectedRegion)
    } else {
      increment(this.deltas.unavailableRegions, input.targetRegion)
    }
    if (input.fallback) {
      increment(this.deltas.regionFallbacks, input.targetRegion)
    }
  }

  recordSql(durationMs: number, success: boolean): void {
    this.deltas.sqlQueries++
    if (!success) {
      this.deltas.sqlFailures++
    }
    this.deltas.sqlLatencyMsMax = Math.max(this.deltas.sqlLatencyMsMax, durationMs)
  }

  recordControlRenewal(durationMs: number, outcome: ControlRenewalOutcome): void {
    this.deltas.controlRenewalLatenciesMs.push(durationMs)
    this.deltas.controlRenewalsByOutcome[outcome] =
      (this.deltas.controlRenewalsByOutcome[outcome] ?? 0) + 1
  }

  recordControlRenewalFlush(flush: ControlRenewalFlush): void {
    this.deltas.controlRenewalFlushLatenciesMs.push(flush.durationMs)
    this.deltas.controlRenewalFlushRowsMax = Math.max(
      this.deltas.controlRenewalFlushRowsMax,
      flush.rows
    )
  }

  recordControlActivityRecovery(success: boolean): void {
    if (success) {
      this.deltas.controlActivityRecoveries++
    } else {
      this.deltas.controlActivityRecoveryFailures++
    }
  }

  recordReadiness(observation: RelayReadinessObservation): void {
    this.write({
      severity: observation.ready && !observation.degraded ? 'INFO' : 'WARNING',
      message: 'Orca Relay readiness check',
      event: 'orca_relay_readiness_check',
      metricVersion: 1,
      ...this.identity,
      ...observation
    })
  }

  recordReadinessGrace(event: RelayReadinessGraceEvent): void {
    const entered = event.grace === 'entered'
    this.write({
      severity: event.grace === 'recovered' ? 'INFO' : 'WARNING',
      message: entered
        ? 'Orca Relay readiness entered last-known-good grace'
        : 'Orca Relay readiness left last-known-good grace',
      event: entered ? 'orca_relay_readiness_grace_entered' : 'orca_relay_readiness_grace_left',
      metricVersion: 1,
      ...this.identity,
      ...event
    })
  }

  recordControlClose(code: number): void {
    const key = String(code)
    this.deltas.controlClosesByCode[key] = (this.deltas.controlClosesByCode[key] ?? 0) + 1
  }

  recordPostProofClose(reason: string): void {
    increment(this.deltas.postProofClosesByReason, reason)
  }

  recordSpliceClose(trigger: string): void {
    this.deltas.spliceClosesByTrigger[trigger] =
      (this.deltas.spliceClosesByTrigger[trigger] ?? 0) + 1
  }

  recordClientAcceptAbandoned(stage: RelayClientAcceptStage, elapsedMs: number): void {
    increment(this.deltas.clientAcceptsAbandonedByStage, stage)
    this.deltas.clientAcceptAbandonedMsMax = Math.max(
      this.deltas.clientAcceptAbandonedMsMax,
      elapsedMs
    )
  }

  recordClientAcceptCompleted(sample: RelayClientAcceptSample): void {
    if (sample.phonePath) {
      increment(this.deltas.clientAcceptsByPhonePath, sample.phonePath)
    }
    this.deltas.clientAcceptTotalsMs.push(sample.totalMs)
    for (const stage of RELAY_CLIENT_ACCEPT_TIMED_STAGES) {
      this.deltas.clientAcceptStageSamplesMs[stage].push(sample.stageMs[stage])
    }
  }

  recordPhoneRejection(code: number): void {
    increment(this.deltas.phoneRejectionsByCode, String(code))
  }

  recordPhoneAttachDeadline(): void {
    this.deltas.phoneAttachDeadlines += 1
  }

  recordPhoneAcceptDatabaseError(): void {
    this.deltas.phoneAcceptDatabaseErrors += 1
  }

  recordResumeConfirmFailure(code: string): void {
    increment(this.deltas.resumeConfirmFailuresByCode, code)
  }

  recordResumeRenewalFailure(): void {
    this.deltas.resumeRenewalFailures += 1
  }

  recordControlRtt(rttMs: number): void {
    const observedBefore = this.deltas.controlRttObserved++
    keepInReservoir(
      this.deltas.controlRttSamplesMs,
      observedBefore,
      rttMs,
      CONTROL_RTT_RESERVOIR_LIMIT
    )
  }

  recordHostPreAuth(path: HostPreAuthPath, outcome: HostPreAuthOutcome, durationMs: number): void {
    const group = this.deltas.preAuthLatency[path][outcome]
    const observedBefore = group.observed++
    // Folded outside the reservoir so a dropped sample cannot hide the worst hello.
    group.maxMs = Math.max(group.maxMs, durationMs)
    const bucket = PRE_AUTH_BUCKET_BOUNDS_MS.findIndex((bound) => durationMs <= bound)
    group.bucketCounts[bucket === -1 ? PRE_AUTH_BUCKET_BOUNDS_MS.length : bucket]! += 1
    keepInReservoir(group.samplesMs, observedBefore, durationMs, PRE_AUTH_RESERVOIR_LIMIT)
  }

  start(readCounts: () => RelayProcessCounts, intervalMs = 30_000): void {
    if (this.timer) {
      return
    }
    this.eventLoop.enable()
    this.timer = setInterval(() => this.flush(readCounts()), intervalMs)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
    }
    this.timer = null
    this.eventLoop.disable()
  }

  regionalRehomeRuntimeSafety(): RegionalRehomeRuntimeSafety {
    return {
      observedAt: this.lastFlushAt,
      sqlFailures: this.lastFlushedSafety.sqlFailures + this.deltas.sqlFailures,
      reconnects: this.lastFlushedSafety.reconnects + this.deltas.reconnects,
      controlActivityRecoveryFailures:
        this.lastFlushedSafety.controlActivityRecoveryFailures +
        this.deltas.controlActivityRecoveryFailures
    }
  }

  flush(counts: RelayProcessCounts): void {
    this.lastFlushAt = Date.now()
    const deltas = this.deltas
    this.lastFlushedSafety = {
      sqlFailures: deltas.sqlFailures,
      reconnects: deltas.reconnects,
      controlActivityRecoveryFailures: deltas.controlActivityRecoveryFailures
    }
    this.deltas = emptyDeltas()
    const acceptTotals = latencySummary(deltas.clientAcceptTotalsMs)
    const acceptStageP95 = (stage: RelayClientAcceptTimedStage): number =>
      roundMs(percentile(deltas.clientAcceptStageSamplesMs[stage], 0.95))
    const controlRtt = latencySummary(deltas.controlRttSamplesMs)
    const controlRenewal = latencySummary(deltas.controlRenewalLatenciesMs)
    const controlRenewalFlush = latencySummary(deltas.controlRenewalFlushLatenciesMs)
    const memory = process.memoryUsage()
    const p99 = this.eventLoop.count === 0 ? 0 : this.eventLoop.percentile(99) / 1_000_000
    // One sample covers a whole freeze, so p99 cannot see a single long one; max can.
    const max = this.eventLoop.count === 0 ? 0 : this.eventLoop.max / 1_000_000
    this.eventLoop.reset()
    this.write({
      severity: 'INFO',
      message: 'Orca Relay runtime metrics',
      event: 'orca_relay_runtime_metrics',
      metricVersion: 2,
      fixLevel: RELAY_FIX_LEVEL,
      role: this.identity.role,
      cellId: this.identity.cellId,
      region: this.identity.region,
      // Which zone this instance runs in; read once at boot, absent until then or off Cloud Run.
      ...(this.instanceZone === undefined ? {} : { instanceZone: this.instanceZone }),
      ...this.tcpCounterFields(),
      ...counts,
      forwardedBytesDelta: deltas.forwardedBytes,
      authSuccessesDelta: deltas.authSuccesses,
      authFailuresDelta: deltas.authFailures,
      reconnectsDelta: deltas.reconnects,
      stickyAssignmentsDelta: deltas.stickyAssignments,
      stickyAssignmentRejectionsDelta: deltas.stickyAssignmentRejections,
      placementAssignmentsDelta: deltas.placementAssignments,
      placementAssignmentRejectionsDelta: deltas.placementAssignmentRejections,
      stickyRejectionsByReasonDelta: deltas.stickyRejectionsByReason,
      placementRejectionsByReasonDelta: deltas.placementRejectionsByReason,
      drainReturnAssignmentsDelta: deltas.drainReturnAssignments,
      drainReturnDeferralsDelta: deltas.drainReturnDeferrals,
      drainReturnRejectionsByReasonDelta: deltas.drainReturnRejectionsByReason,
      drainReturnRetryAfterSecondsMax: deltas.drainReturnRetryAfterSecondsMax,
      drainReturnRetryAfterSecondsSum: deltas.drainReturnRetryAfterSecondsSum,
      // Slot hold time determines throughput; omit empty percentiles like accepts below.
      ...(deltas.drainReturnServiceMs.length === 0
        ? {}
        : {
            drainReturnServiceMsP50: roundMs(percentile(deltas.drainReturnServiceMs, 0.5)),
            drainReturnServiceMsP95: roundMs(percentile(deltas.drainReturnServiceMs, 0.95))
          }),
      ...(deltas.stickyServiceMs.length === 0
        ? {}
        : {
            stickyServiceMsP50: roundMs(percentile(deltas.stickyServiceMs, 0.5)),
            stickyServiceMsP99: roundMs(percentile(deltas.stickyServiceMs, 0.99))
          }),
      ...stickySlotFields(deltas),
      assign503sByCauseDelta: deltas.assign503sByCause,
      assignNonDrain503sDelta: Object.entries(deltas.assign503sByCause)
        .filter(([cause]) => !DRAIN_503_CAUSES.has(cause))
        .reduce((sum, [, count]) => sum + count, 0),
      // Waiters summed over samples / sample count is mean waiting backends (lock-wait seconds per second).
      dbLockWaitSamplesDelta: deltas.dbLockWaitSamples,
      dbLockWaitersByKeyDelta: deltas.dbLockWaitersByKey,
      dbCellRowLockWaitersDirectorDelta: lockWaiters(deltas.dbLockWaitersByKey, 'director'),
      dbCellRowLockWaitersCellDelta: lockWaiters(deltas.dbLockWaitersByKey, 'cell'),
      requestedRegionsDelta: deltas.requestedRegions,
      selectedRegionsDelta: deltas.selectedRegions,
      ...regionCounterFields('requestedRegion', deltas.requestedRegions),
      ...regionCounterFields('selectedRegion', deltas.selectedRegions),
      regionFallbacksDelta: deltas.regionFallbacks,
      unavailableRegionsDelta: deltas.unavailableRegions,
      controlClosesByCodeDelta: deltas.controlClosesByCode,
      // Closes after a host proof but before its control was wired; none is in the line above.
      postProofClosesByReasonDelta: deltas.postProofClosesByReason,
      spliceClosesByTriggerDelta: deltas.spliceClosesByTrigger,
      clientAcceptsAbandonedByStageDelta: deltas.clientAcceptsAbandonedByStage,
      clientAcceptAbandonedMsMax: roundMs(deltas.clientAcceptAbandonedMsMax),
      clientAcceptCompletedDelta: deltas.clientAcceptTotalsMs.length,
      clientAcceptsByPhonePathDelta: deltas.clientAcceptsByPhonePath,
      // Phone refusals by close code; attach deadlines are the 4404s sent with the control still up.
      phoneRejectionsByCodeDelta: deltas.phoneRejectionsByCode,
      phoneAttachDeadlinesDelta: deltas.phoneAttachDeadlines,
      phoneAcceptDatabaseErrorsDelta: deltas.phoneAcceptDatabaseErrors,
      resumeConfirmFailuresByCodeDelta: deltas.resumeConfirmFailuresByCode,
      resumeRenewalFailuresDelta: deltas.resumeRenewalFailures,
      // Omit empty accept percentiles or sparse windows pin p50 to zero and depress p95.
      ...(deltas.clientAcceptTotalsMs.length === 0
        ? {}
        : {
            clientAcceptTotalMsP50: acceptTotals.p50,
            clientAcceptTotalMsP95: acceptTotals.p95,
            clientAcceptTotalMsMax: acceptTotals.max,
            clientAcceptAssignmentMsP95: acceptStageP95('assignment'),
            clientAcceptCredentialMsP95: acceptStageP95('credential'),
            clientAcceptActivityMsP95: acceptStageP95('activity'),
            clientAcceptAttachMsP95: acceptStageP95('attach'),
            clientAcceptBasisMsP95: acceptStageP95('basis')
          }),
      // Count all observed RTTs, including reservoir drops; percentiles describe retained samples only.
      controlRttSamplesDelta: deltas.controlRttObserved,
      controlRttSamplesDroppedDelta: deltas.controlRttObserved - deltas.controlRttSamplesMs.length,
      ...(deltas.controlRttSamplesMs.length === 0
        ? {}
        : {
            controlRttMsP50: controlRtt.p50,
            controlRttMsP95: controlRtt.p95,
            controlRttMsMax: controlRtt.max
          }),
      sqlQueriesDelta: deltas.sqlQueries,
      sqlFailuresDelta: deltas.sqlFailures,
      sqlLatencyMsMax: roundMs(deltas.sqlLatencyMsMax),
      controlRenewalsByOutcomeDelta: deltas.controlRenewalsByOutcome,
      controlRenewalsDelta: deltas.controlRenewalLatenciesMs.length,
      controlRenewalSuccessesDelta: deltas.controlRenewalsByOutcome.renewed ?? 0,
      controlRenewalLeaseMissesDelta:
        deltas.controlRenewalsByOutcome.control_activity_not_found ?? 0,
      controlActivityRecoveriesDelta: deltas.controlActivityRecoveries,
      controlActivityRecoveryFailuresDelta: deltas.controlActivityRecoveryFailures,
      hostHellosShedDelta: deltas.hostHellosShed,
      preAuthLatencyMs: preAuthLatencyFields(deltas.preAuthLatency),
      // Batched row latency is flush duration; use per-flush fields for statement cost.
      controlRenewalLatencyMsP50: controlRenewal.p50,
      controlRenewalLatencyMsP95: controlRenewal.p95,
      controlRenewalLatencyMsMax: controlRenewal.max,
      controlRenewalFlushesDelta: deltas.controlRenewalFlushLatenciesMs.length,
      controlRenewalFlushRowsMax: deltas.controlRenewalFlushRowsMax,
      controlRenewalFlushLatencyMsP95: controlRenewalFlush.p95,
      controlRenewalFlushLatencyMsMax: controlRenewalFlush.max,
      httpLatencyMsMax: roundMs(deltas.httpLatencyMsMax),
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
      eventLoopDelayMsP99: Number(p99.toFixed(3)),
      eventLoopDelayMsMax: Number(max.toFixed(3))
    })
  }
}

function increment(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1
}
