import { PLUGIN_HOOK_SPECS } from '../../../../../shared/plugins/events/plugin-hook-payloads'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { pluginHookWanted, runPluginHook } from '../../../../plugins/hooks/plugin-hook-dispatch'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { approvalReportId, readApprovalReport } from './worker-approval-report'

/**
 * `orchestration.approval.before`: a coordinator's answer, before Orca applies it. Throws
 * PluginHookDeniedError on a deny, so the request stays open for a person.
 */
export async function applyApprovalAnswerPluginHook(input: {
  db: OrchestrationDb
  dispatch: Pick<DispatchContextRow, 'id' | 'task_id'>
  worker: string
  approvalId: string
  decision: 'allow' | 'deny'
  reason: string
  coordinator: string | null
}): Promise<void> {
  if (!pluginHookWanted('orchestration.approval.before')) {
    return
  }
  const summary = reportedSummary(input.db, input.dispatch.id, input.approvalId)
  await runPluginHook(
    'orchestration.approval.before',
    PLUGIN_HOOK_SPECS['orchestration.approval.before'].payload,
    {
      approvalId: input.approvalId,
      dispatchId: input.dispatch.id,
      taskId: input.dispatch.task_id,
      decision: input.decision,
      reason: input.reason,
      worker: input.worker,
      coordinator: input.coordinator,
      summary: summary && {
        title: summary.title,
        ...(summary.tool ? { tool: summary.tool } : {}),
        detail: summary.detail,
        reason: summary.reason
      }
    }
  )
}

/** What the coordinator's card showed: the request as Orca reported it open. */
function reportedSummary(
  db: OrchestrationDb,
  dispatchId: string,
  approvalId: string
): WorkerApprovalPayload['summary'] | null {
  const row = db.getMessageById(approvalReportId(dispatchId, approvalId, 'open'))
  const approval = row ? readApprovalReport(row) : null
  return approval?.approvalId === approvalId ? approval.summary : null
}
