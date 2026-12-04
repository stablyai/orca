import type { Automation } from '../../../../../shared/automations/automation-definition'
import {
  isOrchestrationTrigger,
  type AutomationOrchestrationTrigger
} from '../../../../../shared/automation-orchestration-triggers'
import type { AutomationRunEvent } from '../../../../../shared/automation-event-triggers'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { stopReportId } from '../turn-stops/worker-turn-stop-report'

export type UndeliveredSettlementDeps = {
  notify: (handle: string, messageType: string, committedEscalationId?: string) => void
  automations: () => readonly Automation[]
  runForEvent: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
}

/** A report that already told the coordinator about this Dispatch: its own worker_done, or a stop
 *  or rest report Orca sent for it. Provenance names the Dispatch whichever mailbox the mail landed in. */
function hasDeliveredReport(db: OrchestrationDb, dispatchId: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM messages m
         JOIN message_dispatch_provenance p ON p.message_id = m.id
         WHERE p.dispatch_id = ?
           AND (m.type = 'worker_done' OR m.id GLOB 'msg_stop_*' OR m.id GLOB 'msg_rest_*')
         LIMIT 1`
      )
      .get(dispatchId) !== undefined
  )
}

function workerStoppedRule(automation: Automation): AutomationOrchestrationTrigger | undefined {
  return automation.on?.find(
    (rule): rule is AutomationOrchestrationTrigger =>
      isOrchestrationTrigger(rule) && rule.event === 'worker_stopped'
  )
}

/**
 * A Dispatch settled failed with no report of any kind in its coordinator's mail: the owner hears of
 * it once, by the same escalation path a worker stop report takes, and each automation listening on
 * orchestration.worker_stopped for it starts. A worker_done that arrived is a delivery: nothing here.
 * Runs after the settlement committed; a rolled-back settlement re-reads as still open and says nothing.
 */
export function noticeUndeliveredSettlement(
  db: OrchestrationDb,
  dispatchId: string,
  deps: UndeliveredSettlementDeps
): void {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch || (dispatch.status !== 'failed' && dispatch.status !== 'circuit_broken')) {
    return
  }
  if (hasDeliveredReport(db, dispatchId)) {
    return
  }
  const from =
    db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    dispatch.assignee_handle ??
    dispatch.id
  const describe = (task: string) => {
    const failure = dispatch.last_failure ? ` (${dispatch.last_failure})` : ''
    return {
      subject: 'Worker stopped without delivering its outcome',
      body:
        `${task} settled ${dispatch.status}${failure} with no worker_done or stop report in its coordinator's mail. ` +
        `Dispatch ${dispatch.id}; worker ${from}. Check what it left behind (its worktree's commits, a pull request) ` +
        `and re-dispatch the task or close it.`
    }
  }
  const id = stopReportId(dispatch.id, 'undelivered-settlement')
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id,
      from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe,
      payload: {
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        stopReason: 'undelivered-settlement',
        status: dispatch.status,
        lastFailure: dispatch.last_failure
      }
    },
    deps.notify
  )
  const text = describe(dispatch.task_id).body
  for (const automation of deps.automations()) {
    if (!automation.enabled || !automation.bot) {
      continue
    }
    const rule = workerStoppedRule(automation)
    if (!rule || (rule.dispatch?.length && !rule.dispatch.includes(dispatch.id))) {
      continue
    }
    const event: AutomationRunEvent = {
      triggerId: rule.id,
      source: 'orchestration',
      event: 'worker_stopped',
      // One run per Dispatch: a repeat of this settlement folds into it.
      key: dispatch.id,
      subject: dispatch.id,
      occurredAt: Date.now(),
      actor: from,
      text
    }
    void deps.runForEvent(automation.id, event).catch((error: unknown) => {
      console.warn('[orchestration] worker_stopped automation run failed', automation.id, error)
    })
  }
}
