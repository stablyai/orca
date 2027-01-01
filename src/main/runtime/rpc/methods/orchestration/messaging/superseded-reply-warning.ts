import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  MessageRow
} from '../../../../orchestration/db/orchestration-records'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { readMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import { parseDispatchUtcMs } from '../../../../orchestration/db/messages/dispatch-read-mail'
import { orcaSessionIdOfAddressSql } from '../../../../orchestration/db/orca-session-address-sql'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import {
  hasRunBindingKey,
  runBoundToCoordinator,
  runCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { partyReadsRoleMailbox } from '../../../../orchestration/addressing/role-mailbox-reader'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type { SendRecipientWarning } from './recipient-routing'
import { localOrchestrationCliCommand } from '../../../../orchestration/workers/launch/orchestration-cli-command'

type CoordinatorScope = {
  before?: string
  binding?: { runId: string; handle: string; generations: number }
}

type TaskMail = CoordinatorScope & {
  fromWorker?: string
  toWorker?: DispatchContextRow
}

/** Warn without blocking. Only a worker and its coordinator or direct helper share a task across threads. */
export function supersededReplyWarning(
  db: OrchestrationDb,
  original: MessageRow,
  replier: OrchestrationPartyIdentity,
  assignment: DispatchContextRow | undefined,
  senderPane: string | null
): SendRecipientWarning | undefined {
  const mailbox = original.to_handle
  const runMailbox = mailbox.startsWith('run:')
  const worker =
    assignment && isDispatchAssignee(assignment, replier.address, replier.paneKey)
      ? assignment
      : undefined
  const reader =
    replier.address === mailbox ||
    (runMailbox
      ? partyReadsRoleMailbox(db, mailbox, replier)
      : worker && mailbox === `dispatch:${worker.id}`)
  const changedPane =
    original.sender_pane_key &&
    senderPane &&
    !isEquivalentPaneKey(original.sender_pane_key, senderPane)
  let task: TaskMail | undefined
  if (reader && !changedPane && !db.botRequests.getBotRequest(original.id)) {
    const senderId = runMailbox ? readMessageSenderDispatch(db, original.id)?.dispatchId : undefined
    task = taskMail(db, original, replier, worker, senderPane, senderId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects these columns.
  const newer = db.db
    .prepare(
      `SELECT newer.id, COALESCE(newer.thread_id, newer.id) = ?4 AS same_thread,
         (SELECT COUNT(*) FROM messages later
          WHERE later.to_handle = newer.to_handle AND later.sequence >= newer.sequence) AS rows_since
       FROM messages newer JOIN messages original ON original.sequence = ?3
       WHERE newer.to_handle = ?1 AND newer.from_handle = ?2 AND newer.sequence > ?3
         AND newer.type <> 'heartbeat'
         AND (
           COALESCE(newer.thread_id, newer.id) = ?4
           OR (NOT EXISTS (SELECT 1 FROM bot_requests WHERE message_id = newer.id)
             AND (?5 IS NULL OR newer.created_at < datetime(?5))
             AND (?9 IS NULL OR EXISTS (
               WITH history AS (
                 SELECT rowid AS position, terminal_handle, first_bound_at,
                        ${orcaSessionIdOfAddressSql('terminal_handle')} IS NULL AS terminal
                 FROM run_coordinator_handles WHERE run_id = ?9
               ), bindings AS (
                 -- After the first terminal, a session address can be an alias of an existing binding.
                 SELECT * FROM history h WHERE terminal OR NOT EXISTS (
                   SELECT 1 FROM history t WHERE t.terminal AND t.position < h.position
                 )
               )
               SELECT 1 FROM history binding
               WHERE binding.terminal_handle = ?10
                 AND binding.first_bound_at < original.created_at
                 -- A returning coordinator leaves no new row. Only order complete histories.
                 AND (SELECT COUNT(*) FROM bindings) = ?11
                 AND NOT EXISTS (
                   SELECT 1 FROM bindings successor
                   WHERE (successor.first_bound_at, successor.position) >
                         (binding.first_bound_at, binding.position)
                     AND successor.first_bound_at <= newer.created_at
                 )
             ))
             AND ((?6 IS NOT NULL AND EXISTS (
               SELECT 1 FROM message_dispatch_provenance p
               WHERE p.message_id = newer.id AND p.dispatch_id = ?6
             )) OR (?7 IS NOT NULL
               AND COALESCE(original.redirected_dispatch_id, ?7) = ?7
               AND COALESCE(newer.redirected_dispatch_id, ?7) = ?7
               AND NOT EXISTS (
                 SELECT 1 FROM dispatch_contexts prior
                 WHERE prior.assignee_handle = ?8 AND prior.id <> ?7
                   AND datetime(prior.completed_at) >= original.created_at
               )
             )))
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
      task?.before ?? null,
      task?.fromWorker ?? null,
      task?.toWorker?.id ?? null,
      runMailbox ? (task?.toWorker?.assignee_handle ?? null) : null,
      task?.binding?.runId ?? null,
      task?.binding?.handle ?? null,
      task?.binding?.generations ?? null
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

function taskMail(
  db: OrchestrationDb,
  mail: MessageRow,
  replier: OrchestrationPartyIdentity,
  worker: DispatchContextRow | undefined,
  senderPane: string | null,
  senderId: string | undefined
): TaskMail | undefined {
  const mailbox = mail.to_handle
  const runMailbox = mailbox.startsWith('run:')
  const sender = senderId && db.dispatches.getDispatchContextById(senderId)
  if (sender) {
    if (mailbox === `run:${sender.run_id}`) {
      return { fromWorker: sender.id }
    }
    const scope = coordinatorScope(db, sender, replier.address, replier.paneKey, mail.created_at)
    if (scope) {
      return { fromWorker: sender.id, ...scope }
    }
  }

  // Bare worker addresses can route straight to a Run the worker leads, without a redirect.
  const target = runMailbox
    ? worker
    : mailbox.startsWith('dispatch:')
      ? db.dispatches.getDispatchContextById(mailbox.slice('dispatch:'.length))
      : undefined
  if (
    !target ||
    (runMailbox && parseDispatchUtcMs(target.created_at) > Date.parse(mail.created_at))
  ) {
    return undefined
  }
  const from = mail.from_handle
  const pane = mail.sender_pane_key ?? senderPane
  const scope = coordinatorScope(db, target, from, pane, mail.created_at)
  if (scope) {
    return { toWorker: target, ...scope }
  }
  // A send to a Dispatch may record only the recipient, so check the helper's parent directly.
  const helper = db.dispatchLookup.getLatestDispatchForTerminal(from, pane ?? undefined)
  return helper?.creator_dispatch_id === target.id &&
    isDispatchAssignee(helper, from, pane) &&
    parseDispatchUtcMs(helper.created_at) <= Date.parse(mail.created_at)
    ? { toWorker: target }
    : undefined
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

function coordinatorScope(
  db: OrchestrationDb,
  worker: DispatchContextRow,
  handle: string,
  paneKey: string | null,
  sentAt: string
): CoordinatorScope | undefined {
  const creator = isDispatchCreator(worker, handle, paneKey)
  if (handle === `run:${worker.run_id}` || (worker.creator_dispatch_id && creator)) {
    return {}
  }
  const run = db.runs.getRun(worker.run_id)
  if (!run) {
    return undefined
  }
  if (!hasRunBindingKey(runCoordinatorKey(run))) {
    // Generation two here is the initial coordinator switching away, with no takeover.
    if (creator && run.consumer_generation === 2) {
      return {}
    }
    // run-use overwrites updated_at. The remembered handle keeps its first binding time.
    const generations = run.consumer_generation - 1
    if (hasLedRun(db, run.id, handle)) {
      return { binding: { runId: run.id, handle, generations } }
    }
    const previous = paneKey && db.runs.getCurrentRunForPane(paneKey)?.coordinator_handle
    return previous && hasLedRun(db, run.id, previous)
      ? { binding: { runId: run.id, handle: previous, generations } }
      : undefined
  }

  const current =
    runBoundToCoordinator(run, {
      terminalHandle: handle,
      paneKey,
      orcaSessionId: parseOrcaSessionAddress(handle)
    }) ||
    (!paneKey && handle === run.coordinator_handle)
  if (current) {
    if (run.consumer_generation === 1 || Date.parse(sentAt) > Date.parse(run.updated_at)) {
      return {}
    }
    // Refreshing a terminal handle in the same pane also bumps the consumer generation.
    if (
      paneKey &&
      run.coordinator_pane_key &&
      isEquivalentPaneKey(paneKey, run.coordinator_pane_key)
    ) {
      if (run.consumer_generation === 2 && creator && worker.creator_pane_key) {
        return {}
      }
      if (handle !== run.coordinator_handle && hasLedRun(db, run.id, handle)) {
        return { binding: { runId: run.id, handle, generations: run.consumer_generation } }
      }
    }
    return undefined
  }
  // Only the first handover gives the original creator's mail a known end time.
  return creator && run.consumer_generation === 2 && hasLedRun(db, run.id, handle)
    ? { before: run.updated_at }
    : undefined
}
