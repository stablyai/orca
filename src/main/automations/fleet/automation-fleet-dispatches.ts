import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { currentRunCoordinatorOrcaSessionId } from '../../runtime/orchestration/db/runs/run-coordinator-orca-session'
import { isAutomationFleetSessionId } from './automation-fleet-caller'

/**
 * Whether a Dispatch is an automation's fleet run: its Run's coordinator is that automation. Its
 * run, not worker auto-resume, decides whether a lost worker is placed again (by its retries), so
 * the work never runs twice. Read from the Run, so it holds across a restart.
 */
export function isFleetRunDispatch(db: OrchestrationDb, dispatchId: string): boolean {
  const record = getRemoteDispatch(db, dispatchId)
  const run = record ? db.runs.getRun(record.run_id) : undefined
  const session = run ? currentRunCoordinatorOrcaSessionId(run) : null
  return session !== null && isAutomationFleetSessionId(session)
}
