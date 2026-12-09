import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import type { DispatchContextRow } from '../db/orchestration-records'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  dispatchReportMailbox,
  isDispatchReportType
} from '../workers/reports/dispatch-report-mailbox'
import { resolveLiveSeatStatus } from './chart-run-snapshot-builders'

export function resolveChartAwareReportMailbox(args: {
  db: OrchestrationDb
  runId: string
  type: Parameters<typeof isDispatchReportType>[0]
  dispatchId: string | undefined
}): string {
  const { db, runId, type, dispatchId } = args
  const reporting =
    dispatchId && isDispatchReportType(type) ? db.getDispatchContextById(dispatchId) : undefined
  const baseTo = reporting ? dispatchReportMailbox(db, reporting) : `run:${runId}`
  return reporting ? resolveHierarchyReportTarget(db, runId, reporting, baseTo) : baseTo
}

/**
 * When a chart-rebound worker reports up with no `creator_dispatch_id`, `dispatchReportMailbox`
 * falls back to `run:<id>`. Redirect that report to its live chart manager seat when present.
 */
export function resolveHierarchyReportTarget(
  db: OrchestrationDb,
  runId: string,
  reporting: Pick<DispatchContextRow, 'id' | 'assignee_handle' | 'assignee_orca_session_id'>,
  currentTo: string
): string {
  if (currentTo !== `run:${runId}` || !db.hasAnyRunBlueprints()) {
    return currentTo
  }
  const runBlueprint = db.getRunBlueprint(runId)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    return currentTo
  }
  const fromSeat = db.findSeatByIdentity(runId, {
    dispatchId: reporting.id,
    agentHandle: reporting.assignee_handle,
    orcaSessionId: reporting.assignee_orca_session_id
  })
  if (!fromSeat) {
    return currentTo
  }
  const managerId = runBlueprint.blueprint.edges.find(
    (edge) => edge.kind === 'manages' && edge.target === fromSeat.seatId
  )?.source
  if (!managerId) {
    return currentTo
  }
  const managerStatus = resolveLiveSeatStatus(db, runId, managerId)
  if (managerStatus === 'failed' || managerStatus === 'vacant') {
    return currentTo
  }
  const managerBinding = db.getSeatBinding(runId, managerId)
  const candidateDispatch =
    (managerBinding?.dispatchId
      ? db.getDispatchContextById(managerBinding.dispatchId)
      : undefined) ??
    (managerBinding?.taskId ? db.getDispatchContext(managerBinding.taskId) : undefined)
  if (
    candidateDispatch &&
    candidateDispatch.run_id === runId &&
    (candidateDispatch.status === 'pending' || candidateDispatch.status === 'dispatched')
  ) {
    return `dispatch:${candidateDispatch.id}`
  }
  if (managerBinding?.orcaSessionId) {
    return isOrcaSessionId(managerBinding.orcaSessionId)
      ? formatOrcaSessionAddress(managerBinding.orcaSessionId)
      : `orca_session_id:${managerBinding.orcaSessionId}`
  }
  if (managerBinding?.agentHandle) {
    return managerBinding.agentHandle
  }
  return currentTo
}
