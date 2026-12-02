import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'

/** The Dispatch a resent worker_done can settle; a pending one's preamble has not reached the worker. */
export function openDispatchForResend(
  db: OrchestrationDb,
  address: string,
  paneKey: string | null | undefined
): DispatchContextRow | undefined {
  const open = db.getActiveDispatchForIdentity(address, paneKey ?? undefined)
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
  return `\`orchestration send --from ${address} --type worker_done --subject "<short status>" --body "<summary>" ${ids} --outcome <succeeded|failed>\``
}
