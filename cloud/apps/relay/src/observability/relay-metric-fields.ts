import { RELAY_REGION_METRIC_SEGMENTS } from '@orca-cloud/relay-contract/relay-regions'
import { latencySummary, roundMs } from './latency-samples.js'
import {
  PRE_AUTH_BUCKET_BOUNDS_MS,
  type PreAuthLatency,
  type PreAuthLatencyGroup,
  type RelayMetricDeltas
} from './relay-metric-deltas.js'
import type { HostPreAuthOutcome, HostPreAuthPath } from './relay-runtime-observer.js'

// Emit flat per-region siblings including zeros: quoted nested keys resist log metrics, and absent series disappear from skew joins.
// Nested maps remain authoritative for uncatalogued values such as unhinted.
export function regionCounterFields(
  prefix: 'requestedRegion' | 'selectedRegion',
  counts: Record<string, number>
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(RELAY_REGION_METRIC_SEGMENTS).map(([region, segment]) => [
      `${prefix}${segment}Delta`,
      counts[region] ?? 0
    ])
  )
}

// Counts/buckets include every hello and sum across cells/windows; percentiles use the reservoir and omit empty windows.
export function preAuthLatencyFields(
  latency: PreAuthLatency
): Record<HostPreAuthPath, Record<HostPreAuthOutcome, Record<string, unknown>>> {
  const summarize = (group: PreAuthLatencyGroup): Record<string, unknown> => {
    if (group.observed === 0) {
      return { count: 0 }
    }
    const { p50, p95, p99 } = latencySummary(group.samplesMs)
    const bucketsLeMs: Record<string, number> = {}
    PRE_AUTH_BUCKET_BOUNDS_MS.forEach((bound, index) => {
      bucketsLeMs[String(bound)] = group.bucketCounts[index]!
    })
    bucketsLeMs['+Inf'] = group.bucketCounts[PRE_AUTH_BUCKET_BOUNDS_MS.length]!
    return { count: group.observed, p50, p95, p99, max: roundMs(group.maxMs), bucketsLeMs }
  }
  const byOutcome = (
    groups: Record<HostPreAuthOutcome, PreAuthLatencyGroup>
  ): Record<HostPreAuthOutcome, Record<string, unknown>> => ({
    admitted: summarize(groups.admitted),
    refused: summarize(groups.refused),
    abandoned: summarize(groups.abandoned)
  })
  return {
    beforeCheck: byOutcome(latency.beforeCheck),
    db: byOutcome(latency.db),
    reserve: byOutcome(latency.reserve)
  }
}

// What the sticky slot spent its hold on: the queue before it, then pool waits and
// round trips inside it; per connection, whether one slow connection keeps serving it.
export function stickySlotFields(deltas: RelayMetricDeltas): Record<string, unknown> {
  if (deltas.stickySlotQueueWaitMs.length === 0) {
    return {}
  }
  const queueWait = latencySummary(deltas.stickySlotQueueWaitMs)
  const poolWait = latencySummary(deltas.stickySlotPoolWaitMs)
  const sql = latencySummary(deltas.stickySlotSqlMs)
  const statements = latencySummary(deltas.stickySlotStatements)
  const byConnection: Record<string, Record<string, number>> = {}
  for (const [connectionId, connection] of deltas.stickySlotByConnection) {
    const { p50, p99 } = latencySummary(connection.samplesMs)
    byConnection[String(connectionId)] = {
      requests: connection.requests,
      statements: connection.statements,
      statementMsP50: p50,
      statementMsP99: p99,
      statementMsMax: roundMs(connection.maxMs)
    }
  }
  return {
    stickySlotsDelta: deltas.stickySlotQueueWaitMs.length,
    stickyQueueWaitMsP50: queueWait.p50,
    stickyQueueWaitMsP99: queueWait.p99,
    stickyQueueWaitMsMax: queueWait.max,
    stickyPoolWaitMsP50: poolWait.p50,
    stickyPoolWaitMsP99: poolWait.p99,
    stickySqlMsP50: sql.p50,
    stickySqlMsP99: sql.p99,
    stickyStatementsP50: statements.p50,
    stickyStatementsMax: statements.max,
    // This instance's round-trip speed over every connection; slow-speed directors are the ones that stall.
    stickyStatementMsP50: latencySummary(deltas.stickyStatementMs).p50,
    stickySqlByConnection: byConnection,
    // One per request-connection pair that found the window's table full.
    stickySqlConnectionSamplesDroppedDelta: deltas.stickySlotConnectionSamplesDropped
  }
}

export function lockWaiters(byKey: Record<string, number>, waiterRole: string): number {
  return Object.entries(byKey)
    .filter(([key]) => key.startsWith(`${waiterRole}:relay_cells:`))
    .reduce((sum, [, waiters]) => sum + waiters, 0)
}
