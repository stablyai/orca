import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import type { WorkerTurnStop } from './worker-turn-stop-report'
import type { WorkerGone, WorkerRest } from './worker-presence-report'

// Kept with an undecided rest; the report shows only the end of it.
const STORED_OUTPUT_MAX_CHARS = 2_000

export type RestReport = WorkerRest | (WorkerGone & Pick<WorkerTurnStop, 'settled'>)
export type StoredRest = RestReport & {
  legacyStopKey: string
  legacyReportId?: string
}

/** The `worker_presence.report` column: an undecided rest, kept until it is decided. */
export function storedReport(
  report: RestReport,
  legacy: { legacyStopKey: string; legacyReportId?: string }
): string {
  // Trailing blank lines must not take the place of the words before them.
  const lastOutput = report.lastOutput?.trimEnd()
  return JSON.stringify({
    ...report,
    lastOutput: lastOutput && sliceTailAtCodeUnitLimit(lastOutput, STORED_OUTPUT_MAX_CHARS),
    legacyStopKey: legacy.legacyStopKey,
    ...(legacy.legacyReportId ? { legacyReportId: legacy.legacyReportId } : {})
  })
}

export function parseRest(report: string): StoredRest | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only observeWorker writes this column, from a StoredRest.
    const rest = JSON.parse(report) as StoredRest
    return typeof rest?.from === 'string' && typeof rest.reason === 'string' ? rest : null
  } catch {
    return null
  }
}
