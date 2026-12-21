import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import {
  WORKER_RELEASABLE_STATES,
  workerKeepOpenReason,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import { getFollowUpDispatch } from '../../db/dispatch-context/worker-follow-up-lineage'
import { escalateWorkerFailure } from './worker-failure-escalation'

/** Stages a terminal or agent exit writes when it fails a working worker. */
const EXIT_REPORTED_STAGES = ['process_exited', 'agent_session_lost', 'terminal_missing']
/** Normal status mail; drop it for a high-priority escalation. */
const LOSS_PRIORITY = { notice: true } as const

/** A kept-open worker's terminal or agent is gone without anyone releasing it: its coordinator hears so once, with how to reopen it. */
export function noticeKeptOpenWorkerTerminalLost(
  db: OrchestrationDb,
  resource: WorkerTerminalResourceRow,
  cause: string,
  notify: (handle: string, messageType: string) => void
): MessageRow | null {
  const dispatchId = resource.owner_dispatch_id
  const worker = db.getWorkerDispatch(dispatchId)
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    !workerKeepOpenReason(resource) ||
    !dispatch ||
    // A working worker's own exit report covers it; a stopped one was ended on purpose.
    !worker ||
    !WORKER_RELEASABLE_STATES.includes(worker.state) ||
    // This exit failed a still-working worker, and that failure is already mailed.
    EXIT_REPORTED_STAGES.includes(worker.stage) ||
    // A follow-up already continues the conversation elsewhere.
    getFollowUpDispatch(db, dispatchId)
  ) {
    return null
  }
  const process = resource.process_incarnation ?? resource.terminal_handle
  return escalateWorkerFailure(
    db,
    dispatch,
    {
      // One loss is one mail, across restarts too.
      id: `msg_keptlost_${createHash('sha256')
        .update(JSON.stringify([resource.id, process]))
        .digest('hex')
        .slice(0, 24)}`,
      from: `dispatch:${dispatchId}`,
      describe: (task) => ({
        subject: 'A kept-open worker is no longer running',
        body: `The worker of ${task} was kept open, but ${cause}. Its conversation is saved. To continue it, run: orca orchestration send --to dispatch:${dispatchId} --subject "<subject>" --body "<message>". Orca reopens it in a new terminal, still kept open.`
      }),
      payload: { dispatchId, resourceId: resource.id, cause, reopenWith: `dispatch:${dispatchId}` },
      ...LOSS_PRIORITY
    },
    notify
  )
}
