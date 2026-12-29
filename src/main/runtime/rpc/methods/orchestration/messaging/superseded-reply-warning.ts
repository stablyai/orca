import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  MessageRow
} from '../../../../orchestration/db/orchestration-records'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { readMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { SendRecipientWarning } from './recipient-routing'
import { localOrchestrationCliCommand } from '../../../../orchestration/workers/launch/orchestration-cli-command'

/** Warns, without blocking, when the sender wrote again after the message being answered and the
 *  replier has not answered that newer mail yet. Newer mail counts on the same thread, or anywhere
 *  between a worker and its coordinator on one Dispatch, since all of that pair's mail is one task;
 *  other pairs, such as two bots or a worker asking a bot, carry unrelated topics and stay thread-scoped. */
export function supersededReplyWarning(
  db: OrchestrationDb,
  original: Pick<
    MessageRow,
    'id' | 'from_handle' | 'to_handle' | 'sender_pane_key' | 'sequence' | 'thread_id'
  >
): SendRecipientWarning | undefined {
  const taskMailToWorker = isTaskMailToWorker(db, original)
  const senderDispatchId =
    taskMailToWorker || db.botRequests.getBotRequest(original.id)
      ? undefined
      : readMessageSenderDispatch(db, original.id)?.dispatchId
  const workerDispatchId =
    senderDispatchId && isWorkersCoordinatorMailbox(db, senderDispatchId, original.to_handle)
      ? senderDispatchId
      : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects these columns.
  const newer = db.db
    .prepare(
      `SELECT newer.id, COALESCE(newer.thread_id, newer.id) = ?4 AS same_thread,
         (SELECT COUNT(*) FROM messages later
          WHERE later.to_handle = newer.to_handle AND later.sequence >= newer.sequence) AS rows_since
       FROM messages newer
       WHERE newer.to_handle = ?1 AND newer.from_handle = ?2 AND newer.sequence > ?3
         AND newer.type <> 'heartbeat'
         AND (
           COALESCE(newer.thread_id, newer.id) = ?4
           OR ?5 = 1
           OR EXISTS (
             SELECT 1 FROM message_dispatch_provenance provenance
             WHERE provenance.message_id = newer.id AND provenance.dispatch_id = ?6
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM messages answer
           WHERE answer.thread_id = COALESCE(newer.thread_id, newer.id) AND answer.reply_to = newer.id
         )
       ORDER BY newer.sequence DESC LIMIT 1`
    )
    .get(
      original.to_handle,
      original.from_handle,
      original.sequence,
      original.thread_id ?? original.id,
      taskMailToWorker ? 1 : 0,
      workerDispatchId
    ) as { id: string; same_thread: number; rows_since: number } | undefined
  if (!newer) {
    return undefined
  }
  const where = newer.same_thread ? 'on this thread' : 'on this task'
  return {
    code: 'superseded_reply',
    recipient: original.from_handle,
    message: `${newer.id} from ${original.from_handle} ${where} is newer than the message you answered; read it with \`${localOrchestrationCliCommand()} orchestration inbox --terminal ${original.to_handle} --limit ${newer.rows_since} --full\`, and send a correction if your reply no longer fits.`
  }
}

/** Whether mail in a worker's own mailbox came from its coordinator, or its parent or helper worker. */
function isTaskMailToWorker(
  db: OrchestrationDb,
  mail: Pick<MessageRow, 'from_handle' | 'to_handle' | 'sender_pane_key'>
): boolean {
  if (!mail.to_handle.startsWith('dispatch:')) {
    return false
  }
  const worker = db.dispatches.getDispatchContextById(mail.to_handle.slice('dispatch:'.length))
  const run = worker && db.runs.getRun(worker.run_id)
  if (!run) {
    return false
  }
  const from = mail.from_handle
  if (
    from === `run:${run.id}` ||
    from === run.coordinator_handle ||
    runBoundToCoordinator(run, {
      terminalHandle: from,
      paneKey: mail.sender_pane_key,
      orcaSessionId: parseOrcaSessionAddress(from)
    })
  ) {
    return true
  }
  // The Run's binding moves on run-use; its address history and the Dispatch keep who led it.
  if (hasLedRun(db, run.id, from) || isDispatchCreator(worker, from, mail.sender_pane_key)) {
    return true
  }
  // Mail addressed to a Dispatch records no sender Dispatch, so find it by the sender's terminal.
  const sender = db.dispatchLookup.getLatestDispatchForTerminal(
    from,
    mail.sender_pane_key ?? undefined
  )
  const senderParent = sender && creatorDispatch(db, sender)
  return (
    !!senderParent &&
    worker.assignee_handle !== null &&
    isDispatchAssignee(senderParent, worker.assignee_handle, worker.assignee_pane_key)
  )
}

function hasLedRun(db: OrchestrationDb, runId: string, address: string | null): boolean {
  return address !== null && db.runs.getRunMailboxOwnerIdsForHandle(address, null).includes(runId)
}

function isDispatchCreator(
  dispatch: DispatchContextRow,
  handle: string,
  paneKey: string | null
): boolean {
  const session = parseOrcaSessionAddress(handle)
  return (
    isDispatchAssignee(
      { assignee_handle: dispatch.creator_handle, assignee_pane_key: dispatch.creator_pane_key },
      handle,
      paneKey
    ) ||
    (session !== null && session === dispatch.creator_orca_session_id)
  )
}

function creatorDispatch(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id'>
): DispatchContextRow | undefined {
  return dispatch.creator_dispatch_id
    ? db.dispatches.getDispatchContextById(dispatch.creator_dispatch_id)
    : undefined
}

/** Whether `mailbox` is this worker's Run, or a Run led by its coordinator or parent worker. */
function isWorkersCoordinatorMailbox(
  db: OrchestrationDb,
  dispatchId: string,
  mailbox: string
): boolean {
  const worker = db.dispatches.getDispatchContextById(dispatchId)
  if (!worker || !mailbox.startsWith('run:')) {
    return false
  }
  const runId = mailbox.slice('run:'.length)
  if (runId === worker.run_id) {
    return true
  }
  const run = db.runs.getRun(runId)
  if (!run) {
    return false
  }
  if (
    hasLedRun(db, worker.run_id, mailboxAddressOf(runCoordinatorKey(run))) ||
    runBoundToCoordinator(run, {
      terminalHandle: worker.creator_handle,
      paneKey: worker.creator_pane_key,
      orcaSessionId: worker.creator_orca_session_id
    })
  ) {
    return true
  }
  const parent = creatorDispatch(db, worker)
  return (
    !!parent &&
    runBoundToCoordinator(run, {
      terminalHandle: parent.assignee_handle,
      paneKey: parent.assignee_pane_key,
      orcaSessionId: parent.assignee_orca_session_id
    })
  )
}
