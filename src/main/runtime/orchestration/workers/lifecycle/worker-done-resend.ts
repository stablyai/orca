import { MAIL_EXAMPLE_NOTE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, MessageRow } from '../../db/orchestration-records'

/** The Dispatch a resent worker_done can settle; a pending one's preamble has not reached the worker. */
export function openDispatchForResend(
  db: OrchestrationDb,
  address: string,
  paneKey: string | null | undefined
): DispatchContextRow | undefined {
  const open = db.dispatchLookup.getActiveDispatchForIdentity(address, paneKey ?? undefined)
  return open?.status === 'dispatched' ? open : undefined
}

/** The worker_done command to resend, filled with the open Dispatch's ids when the sender has one. */
export function workerDoneResendCommand(
  address: string,
  open: Pick<DispatchContextRow, 'id' | 'task_id'> | undefined
): string {
  const ids = open
    ? `--task-id ${open.task_id} --dispatch-id ${open.id}`
    : '--task-id <task id> --dispatch-id <dispatch id>'
  return `\`orchestration send --from ${address} --type worker_done --subject '<short status>' --body '<summary>' ${ids} --outcome <succeeded|failed>\` ${MAIL_EXAMPLE_NOTE}`
}

// The open Dispatch is only a hint: the resent report must name its ids itself (#9650).
// The coordinator also receives this reason, so it names the sender rather than "you".
export function workerDoneRejectionReason(
  db: OrchestrationDb,
  msg: MessageRow,
  requirement: string
): string {
  const open = openDispatchForResend(db, msg.from_handle, msg.sender_pane_key)
  const command = workerDoneResendCommand(msg.from_handle, open)
  return open
    ? `worker_done requires ${requirement}. The sender's open Dispatch is ${open.id} (task ${open.task_id}). If this report is for task ${open.task_id}, the sender can resend with its Orca CLI's ${command}.`
    : `worker_done requires ${requirement}. The sender can resend with its Orca CLI's ${command}, using the ids from its Dispatch prompt.`
}
