import { isAutomationCoordinatorAddress } from '../../../../../shared/orchestration/automation-coordinator'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'

/** A headless automation coordinator must name itself and its Run to retry; a creator Dispatch reports elsewhere. */
export function automationRetryContext(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>
): { from: string; runId: string } | undefined {
  if (!dispatchReportMailbox(db, dispatch).startsWith('run:')) {
    return undefined
  }
  const run = db.getRun(dispatch.run_id)
  const from = run && run.legacy !== 1 ? run.coordinator_handle : null
  return run && from && isAutomationCoordinatorAddress(from) ? { from, runId: run.id } : undefined
}
