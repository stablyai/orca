import type { StuckPlan } from './release-stuck-plan'
import { targetJson, type ReleaseStuckTarget } from './release-stuck-target'

export type RowOutcome =
  | 'released'
  | 'already_released'
  | 'still_stuck'
  | 'pending'
  | 'kept'
  | 'skipped'
  | 'failed'
  | 'unresolved'
  | 'not_attempted'

/** Never carries an error's message or data: those can hold the bulk argv as a retry hint. */
export type RowResult = {
  dispatchId: string
  requestId: string | null
  outcome: RowOutcome
  state: string | null
  reason: string | null
  processAction: string | null
  errorCode: string | null
  ms: number
}

export type StopReason =
  | 'limit'
  | 'interrupted'
  | 'release_unresolved'
  | 'runtime_incompatible'
  | 'runtime_unavailable'
  | 'forbidden'
  | 'terminal_service_unresponsive'
  | 'listing_incomplete'
  | 'remote_requires_run'
  | 'target_placeholder'
  | 'target_mismatch'
  | 'invalid_argument'

export type ReleaseStuckReport = {
  dryRun: boolean
  target: ReleaseStuckTarget | null
  run: string | undefined
  limit: number | undefined
  phase: 'validation' | 'listing' | 'releasing' | 'done'
  plan: StuckPlan | null
  fallback: boolean
  results: RowResult[]
  stoppedBy: StopReason | null
  inFlightDispatchId: string | null
  error: { code: string; message: string } | null
  elapsedMs: number
}

export function newReport(dryRun: boolean): ReleaseStuckReport {
  return {
    dryRun,
    target: null,
    run: undefined,
    limit: undefined,
    phase: 'validation',
    plan: null,
    fallback: false,
    results: [],
    stoppedBy: null,
    inFlightDispatchId: null,
    error: null,
    elapsedMs: 0
  }
}

export function plannedCount(report: ReleaseStuckReport): number {
  const candidates = report.plan?.candidates.length ?? 0
  return report.limit === undefined ? candidates : Math.min(candidates, report.limit)
}

export function countOutcome(report: ReleaseStuckReport, outcome: RowOutcome): number {
  return report.results.filter((row) => row.outcome === outcome).length
}

/** Candidates never reached (a limit, a stop) count as not attempted, alongside rows whose request never left. */
export function notAttemptedCount(report: ReleaseStuckReport): number {
  if (report.dryRun || report.phase === 'validation' || report.phase === 'listing') {
    return 0
  }
  return (
    countOutcome(report, 'not_attempted') +
    (report.plan?.candidates.length ?? 0) -
    report.results.length
  )
}

function group(ids: string[]): { count: number; dispatchIds: string[] } {
  return { count: ids.length, dispatchIds: [...ids] }
}

export function reportJson(report: ReleaseStuckReport): Record<string, unknown> {
  const plan = report.plan
  const unresolved = report.results.filter((row) => row.outcome === 'unresolved')
  return {
    ok: report.error === null && exitCodeFor(report) === 0,
    result: {
      dryRun: report.dryRun,
      target: report.target ? targetJson(report.target) : null,
      scope: { run: report.run ?? null },
      limit: report.limit ?? null,
      phase: report.phase,
      plan: plan
        ? {
            total: plan.total,
            candidates: plan.candidates.length,
            fallback: report.fallback,
            excluded: {
              running_now: group(plan.excluded.running_now),
              still_working: group(plan.excluded.still_working),
              host_unreadable: group(plan.excluded.host_unreadable),
              paired_server: group(plan.excluded.paired_server),
              remote_unsupported: Object.fromEntries(
                [...plan.remoteUnsupported].map(([host, ids]) => [host, group(ids)])
              )
            },
            changedDuringListing: group(plan.changedDuringListing)
          }
        : null,
      results: report.results,
      summary: {
        released: countOutcome(report, 'released'),
        releasedClosedAgentTerminal: report.results.filter(
          (row) => row.outcome === 'released' && row.processAction === 'closed_agent_terminal'
        ).length,
        alreadyReleased: countOutcome(report, 'already_released'),
        stillStuck: countOutcome(report, 'still_stuck'),
        pending: countOutcome(report, 'pending'),
        kept: countOutcome(report, 'kept'),
        skipped: countOutcome(report, 'skipped'),
        failed: countOutcome(report, 'failed'),
        unresolved: unresolved.length,
        notAttempted: notAttemptedCount(report)
      },
      unresolved: unresolved.map((row) => ({
        dispatchId: row.dispatchId,
        requestId: row.requestId
      })),
      inFlightDispatchId: report.inFlightDispatchId,
      stoppedBy: report.stoppedBy,
      elapsedMs: report.elapsedMs
    },
    ...(report.error ? { error: report.error } : {})
  }
}

const FAILING_STOPS: ReadonlySet<StopReason> = new Set([
  'release_unresolved',
  'runtime_incompatible',
  'runtime_unavailable',
  'forbidden',
  'terminal_service_unresponsive',
  'listing_incomplete',
  'remote_requires_run',
  'target_placeholder',
  'target_mismatch',
  'invalid_argument'
])

/** Still stuck, kept, pending and skipped are expected outcomes; a failed, unresolved or unsent row is not. */
export function exitCodeFor(report: ReleaseStuckReport): number {
  if (report.stoppedBy === 'interrupted') {
    return 130
  }
  if (report.stoppedBy && FAILING_STOPS.has(report.stoppedBy)) {
    return 1
  }
  // A row whose request never left released nothing; rows a limit left for later have no row.
  const unfinished =
    countOutcome(report, 'failed') +
    countOutcome(report, 'unresolved') +
    countOutcome(report, 'not_attempted')
  return unfinished > 0 ? 1 : 0
}
