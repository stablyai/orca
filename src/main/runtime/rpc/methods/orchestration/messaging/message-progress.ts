import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import {
  isPeerCoordinatorAddress,
  mailboxAddressOf,
  runCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { getRemoteOwnedQuestion } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { mailboxOwnerPane } from '../../../../orchestration/mailbox/routing/mailbox-owner-pane'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { structuredMailWasDeliveredWhole } from '../../../../orchestration/mailbox/structured-mail/structured-mail-whole'
import { journalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type { MessageFact as Fact } from '#shared/orchestration/mailbox/orchestration-check-output'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveOrchestrationCaller } from '../runs/run-scope'

const UNKNOWN: Fact = { state: 'unknown' }
const NO: Fact = { state: 'no' }
const yes = (at: unknown): Fact =>
  typeof at === 'string' || typeof at === 'number'
    ? { state: 'yes', at: new Date(at).toISOString() }
    : { state: 'yes' }

/** What stored records prove about one message, or undefined for anyone but its sender or recipient. */
export async function readMessageProgress(id: string, from: string | undefined, ctx: RpcContext) {
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const message = db.inbox.getMessageById(id)
  if (!message || !callerIsParty(db, message, from, ctx)) {
    return undefined
  }
  const { to_handle: to } = message
  const runId = to.startsWith('run:') ? to.slice('run:'.length) : ''
  const dispatchId = to.startsWith('dispatch:') ? to.slice('dispatch:'.length) : ''
  const run = db.runs.getRun(runId)
  // A paired server records its own reads and replies.
  if (
    message.delivery_contract !== 'current_delivery' ||
    db.peerMail.getPeerMailMessage(id) ||
    getRemoteOwnedQuestion(db, id) ||
    db.federatedDispatches.getFederatedDispatch(dispatchId) ||
    db.runs.getRun(message.run_id)?.home_database === 'remote' ||
    isPeerCoordinatorAddress(run?.coordinator_handle)
  ) {
    return { seen: UNKNOWN, working: UNKNOWN, done: UNKNOWN }
  }
  const done = readDone(db, message, [
    to,
    db.dispatches.getDispatchContextById(dispatchId)?.assignee_handle,
    run && mailboxAddressOf(runCoordinatorKey(run))
  ])
  const stored = await readSeen(db, message)
  const seen = stored.state !== 'yes' && done.state === 'yes' ? done : stored
  // Read again: the Run may name another session since Seen. Its time has whole seconds.
  const bound = db.runs.getRun(runId)
  const moved = !!bound && !!seen.at && Date.parse(bound.updated_at) + 999 >= Date.parse(seen.at)
  return { seen, working: moved ? UNKNOWN : readWorking(ctx, message, seen), done }
}

function callerIsParty(
  db: OrchestrationDb,
  message: MessageRow,
  from: string | undefined,
  { runtime, orchestrationCaller, orchestrationCompatibilityEvidence }: RpcContext
): boolean {
  // A paired Orca forwards for any of its terminals, so its call proves no party.
  if ((!from && !orchestrationCaller) || orchestrationCaller?.kind === 'peer') {
    return false
  }
  let caller: ReturnType<typeof resolveOrchestrationCaller>
  try {
    caller = resolveOrchestrationCaller(runtime, {
      callerTerminalHandle: from ?? '',
      callerSession: orchestrationCaller,
      callerEvidence: orchestrationCaller ? undefined : orchestrationCompatibilityEvidence
    })
  } catch (error) {
    // A refused caller still finds the message, as anyone does.
    if (error instanceof OrchestrationError) {
      return false
    }
    throw error
  }
  const address = caller && mailboxAddressOf(caller)
  const pane = caller?.paneKey ?? undefined
  const ranIn = orchestrationCaller ? undefined : orchestrationCompatibilityEvidence?.paneKey
  // A terminal that names another one gets no answer, also before its agent's hooks attest it.
  if (!caller || !address || (ranIn && !(pane && isEquivalentPaneKey(ranIn, pane)))) {
    return false
  }
  const own = [
    address,
    ...db.runs.runsBoundToCoordinator(caller).map((run) => `run:${run.id}`),
    ...db.dispatchLookup
      .getActiveDispatchMailboxOwners(address, pane)
      .map((dispatch) => `dispatch:${dispatch.id}`)
  ]
  // A question names only its Dispatch, which stays its worker's after it finished.
  const asked = db.questions.getQuestion(message.id)
  const askedBy = asked && db.dispatches.getDispatchContextById(asked.dispatch_id)
  return (
    own.includes(message.from_handle) ||
    own.includes(message.to_handle) ||
    (!!askedBy && isDispatchAssignee(askedBy, address, pane)) ||
    (!!pane && !!message.sender_pane_key && isEquivalentPaneKey(message.sender_pane_key, pane))
  )
}

function readDone(db: OrchestrationDb, message: MessageRow, recipient: unknown[]): Fact {
  const question = db.questions.getQuestion(message.id)
  if (question) {
    return question.status === 'answered' ? yes(question.answered_at) : NO
  }
  // Orca's own notice that nobody answered is stored as a reply too, and loses its mark once the bot answers.
  const replies = db.db
    .prepare(
      `SELECT from_handle, strftime('%Y-%m-%dT%H:%M:%SZ', created_at) AS at FROM messages
        WHERE thread_id = ? AND reply_to = ?
          AND instr(COALESCE(payload, ''), '"botRequestNotice"') = 0
        ORDER BY instr(COALESCE(payload, ''), '"botAnswer"') = 0, sequence`
    )
    .all(message.thread_id ?? message.id, message.id)
  // Any agent may reply to plain mail, so another agent's reply proves nothing.
  const own = replies.find((reply) => recipient.includes(reply.from_handle))
  return own ? yes(own.at) : replies.length > 0 ? UNKNOWN : NO
}

/** `read` and `delivered_at` alone prove nothing: Orca sets both for mail no agent took. */
async function readSeen(db: OrchestrationDb, message: MessageRow): Promise<Fact> {
  const { id: message_id, to_handle: mailbox_handle } = message
  const checked = db.db
    .prepare(
      `SELECT strftime('%Y-%m-%dT%H:%M:%SZ', acknowledged_at) AS at FROM deliveries
        WHERE run_id = ? AND mailbox_handle = ? AND status = 'acknowledged'
          AND instr(message_ids, json_quote(?)) > 0 ORDER BY created_at DESC LIMIT 1`
    )
    .get(message.run_id, mailbox_handle, message_id)
  if (message.read && checked) {
    return yes(checked.at)
  }
  const custody = structuredMailboxCustody(mailbox_handle, db)
  const held = db.structuredMailSends.getStructuredMailSend(mailbox_handle, message_id)
  const session_id = held?.session_id ?? (typeof custody === 'object' ? custody.sessionId : '')
  const operation_id = held?.operation_id ?? message.whole_offer_operation_id
  if (operation_id) {
    const attempt = { mailbox_handle, message_id, session_id, operation_id, minted_at_ms: 0 }
    const host = session_id ? getStructuredAgentSessionHost() : undefined
    // Read from the saved journal: this opens no chat.
    const card =
      host &&
      (await journalSqlReads(host.deps.journalDatabase.readers, session_id)
        .mailObservation(attempt)
        .catch(() => undefined))
    if (card?.state.kind === 'accepted') {
      const whole = !card.notAnswered && structuredMailWasDeliveredWhole(attempt, message, card)
      return whole ? yes(card.handedOverAt) : UNKNOWN
    }
    // Handed over without an answer, now or in an earlier offer, or unreadable: the agent may have it.
    const offered = (message.whole_offer_operation_id ?? operation_id) !== operation_id
    const queued = card?.state.kind === 'waiting' && !card.state.handingOver
    return queued && !offered && !message.read ? NO : UNKNOWN
  }
  return message.read || message.delivered_at ? UNKNOWN : NO
}

function readWorking({ runtime }: RpcContext, message: MessageRow, seen: Fact): Fact {
  if (seen.state === 'no') {
    return NO
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const custody = structuredMailboxCustody(message.to_handle, db)
  const pane =
    typeof custody === 'object'
      ? chatPaneKey(custody.sessionId)
      : (mailboxOwnerPane(db, message.to_handle) ??
        runtime.parts.records.getTerminalPaneKey(message.to_handle))
  const row = pane && seen.at ? runtime.parts.agents.readAgentStatusOfPanes([pane])[0] : undefined
  if (
    !seen.at ||
    !row ||
    row.providerSessionOnly ||
    row.restoredUnconfirmed ||
    row.commandOnly ||
    row.sessionBoundary ||
    row.turnEndDisposition === 'ambiguous' ||
    (row.workingMode === 'monitoring' && !row.mainAgent)
  ) {
    return UNKNOWN
  }
  const seenAt = Date.parse(seen.at)
  // The same instant proves no order, and SQLite stores whole seconds.
  const after = seenAt + (seenAt % 1000 === 0 ? 1000 : 1)
  const main = row.mainAgent ?? row
  if (main.state === 'working') {
    return (row.evidenceObservedAt ?? row.receivedAt) >= after &&
      isAgentStatusFresh({ ...row, updatedAt: row.receivedAt }, Date.now())
      ? yes(Math.max(seenAt, row.turnStartedAt ?? main.stateStartedAt))
      : UNKNOWN
  }
  const endedAt =
    row.turnEndedAt ??
    (row.structuredHost && main.state === 'done' ? main.stateStartedAt : undefined)
  if (endedAt === undefined) {
    return UNKNOWN
  }
  if (endedAt >= after) {
    return yes(row.turnStartedAt && Math.max(seenAt, row.turnStartedAt))
  }
  return endedAt < seenAt ? NO : UNKNOWN
}
