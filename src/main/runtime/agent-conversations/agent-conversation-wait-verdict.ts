import {
  AGENT_WAIT_REPLY_MAX_BYTES,
  type AgentSendChatTarget,
  type AgentWaitReply,
  type AgentWaitVerdict as WaitVerdict
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { isQuietBotResult } from '../../../shared/bot-quiet-result'
import { structuredAgentSessionTurnReply } from '../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readAgentJournalTurnOutcome } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionSendTurn } from '../../../shared/structured-agent-session-send-turn'
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  observeStructuredSend,
  type StructuredSendObservation,
  type StructuredSendObservationHost
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'

export type AgentSendAdmissionStore = Pick<
  StructuredAgentSessionHost['deps']['store'],
  'getRecord' | 'readCommandReceipt'
>

/** The receipt's chat must still hold the admission it recorded, for this caller, in the
 *  session that took it. */
export async function admissionFence(
  store: AgentSendAdmissionStore,
  chat: AgentSendChatTarget,
  callerKey: string,
  signal?: AbortSignal
): Promise<WaitVerdict | null> {
  if (signal?.aborted) {
    return { status: 'unproven', reason: 'unread' }
  }
  if (!store.getRecord(chat.sessionId)) {
    return { status: 'unproven', reason: 'session_gone' }
  }
  let admitted
  try {
    admitted = await store.readCommandReceipt(
      { kind: 'global' },
      chat.operationId,
      signal ? { signal } : undefined
    )
  } catch {
    return { status: 'unproven', reason: 'unread' }
  }
  if (signal?.aborted) {
    return { status: 'unproven', reason: 'unread' }
  }
  if (admitted.verdict === 'absent') {
    return { status: 'unproven', reason: 'admission_missing' }
  }
  if (admitted.verdict === 'unreadable') {
    return { status: 'unproven', reason: 'admission_unreadable' }
  }
  const { receipt } = admitted
  if (receipt.sessionId !== chat.sessionId) {
    return { status: 'fenced', reason: 'session_replaced' }
  }
  return receipt.method === 'agentSession.send' &&
    receipt.callerKey === callerKey &&
    receipt.fingerprint === chat.commandFingerprint &&
    receipt.status === 'accepted'
    ? null
    : { status: 'unproven', reason: 'admission_mismatch' }
}

/** This send's own verdict now; `timed_out` while its card waits or its turn runs. `final` also
 *  reads what the person is being asked, which only a timed-out answer reports. */
export async function readAgentSendVerdict(
  host: StructuredSendObservationHost,
  chat: AgentSendChatTarget,
  final = true,
  signal?: AbortSignal,
  reply = false
): Promise<WaitVerdict> {
  const { sessionId, operationId } = chat
  // Only the rows that say who opened and ran each turn: the turn's tool output never matters here.
  const observed = await observeStructuredSend(
    host,
    { sessionId, clientMessageId: operationId },
    { throughAnchoredTurns: true, withoutToolOutput: true, sendTurnEvidence: true },
    signal ? { signal } : undefined
  )
  const verdict = await judgeSend(observed, chat, final)
  if (verdict.status !== 'done') {
    return verdict
  }
  const { turnItemId, ...done } = verdict
  if (!reply || done.turn !== 'own' || done.outcome !== 'success') {
    return done
  }
  try {
    return await readMatchedReply(host, chat, turnItemId, done, signal)
  } catch (error) {
    // Optional text can time out after the ordinary wait has already proved completion.
    if (signal?.aborted) {
      return { ...done, reply: { unavailable: 'incomplete' } }
    }
    throw error
  }
}

async function readMatchedReply(
  host: StructuredSendObservationHost,
  chat: AgentSendChatTarget,
  turnItemId: string,
  done: Extract<WaitVerdict, { status: 'done' }>,
  signal?: AbortSignal
): Promise<WaitVerdict> {
  const { sessionId, operationId } = chat
  // A large prose window can exceed the reader budget even for a small reply.
  const target = { sessionId, clientMessageId: operationId }
  const full = await observeStructuredSend(
    host,
    target,
    { throughAnchoredTurns: true, withoutToolOutput: true, withoutReasoning: true },
    { signal }
  ).catch(() => null)
  signal?.throwIfAborted()
  // Re-prove attribution without prose when the optional read failed.
  const current =
    full ??
    (await observeStructuredSend(
      host,
      target,
      { throughAnchoredTurns: true, withoutToolOutput: true, sendTurnEvidence: true },
      { signal }
    ))
  const checked = await judgeSend(current, chat, true)
  if (checked.status !== 'done') {
    return checked
  }
  if (
    checked.turnItemId !== turnItemId ||
    checked.turn !== 'own' ||
    checked.outcome !== 'success'
  ) {
    return { status: 'unproven', reason: 'turn_changed' }
  }
  // A clear can be outside the window. A rewind can change the epoch without a clear.
  const reads = await host.journalReads(sessionId)
  const floor = await reads.contextFloor({ signal })
  const cursor = await reads.cursor(signal)
  const turn = current.journal.items.find((item) => item.itemId === turnItemId)
  if (
    !turn ||
    cursor.epoch !== chat.epoch ||
    (floor && (floor.epoch !== chat.epoch || turn.sequence <= floor.sequence))
  ) {
    return { status: 'fenced', reason: 'context_replaced' }
  }
  // A rewind inside a cleared context can preserve the epoch while advancing the head.
  if (cursor.sequence !== current.journal.cursor.sequence) {
    return { status: 'unproven', reason: 'journal_changed' }
  }
  signal?.throwIfAborted()
  return {
    ...done,
    reply: full ? turnReply(full.journal, turnItemId) : { unavailable: 'incomplete' }
  }
}

function turnReply(journal: AgentJournalSnapshot, turnItemId: string): AgentWaitReply {
  if (
    journal.items.some(
      (item) =>
        item.turnScope?.kind === 'turn' &&
        item.turnScope.turnItemId === turnItemId &&
        (item.shortened ||
          (item.body.kind === 'status' && item.body.presentation === 'history-item-too-large'))
    )
  ) {
    return { unavailable: 'incomplete' }
  }
  const { botProse: text } = structuredAgentSessionTurnReply(journal.items, turnItemId)
  if (!text || isQuietBotResult(text)) {
    return { unavailable: 'no_text' }
  }
  return Buffer.byteLength(JSON.stringify(text)) > AGENT_WAIT_REPLY_MAX_BYTES
    ? { unavailable: 'too_large' }
    : { text }
}

type JudgedSend =
  | Exclude<WaitVerdict, { status: 'done' }>
  | (Extract<WaitVerdict, { status: 'done' }> & { turnItemId: string })

async function judgeSend(
  observed: StructuredSendObservation,
  chat: AgentSendChatTarget,
  final: boolean
): Promise<JudgedSend> {
  const { sessionId, operationId, fingerprint } = chat
  if (observed.journal.cursor.epoch !== chat.epoch) {
    return { status: 'fenced', reason: 'context_replaced' }
  }
  if (observed.card) {
    if (agentSessionSendBodyFingerprint(sessionId, observed.card.body) !== fingerprint) {
      return { status: 'unproven', reason: 'edited' }
    }
    if (
      observed.card.state === 'returned' &&
      (observed.card.returnedRejection !== null || observed.card.returnedReason !== null)
    ) {
      return { status: 'refused', reason: 'rejected_before_turn' }
    }
    // Waiting, or returned after a restart for the person to send again: not gone yet.
    return { status: 'timed_out', stage: 'queued' }
  }
  const journal = currentHandoff(observed.journal, operationId)
  if (
    journal.submissions.some(
      (entry) => entry.clientMessageId === operationId && entry.payloadFingerprint !== fingerprint
    )
  ) {
    return { status: 'unproven', reason: 'edited' }
  }
  const placed = structuredAgentSessionSendTurn(journal, {
    clientMessageId: operationId,
    fingerprint
  })
  switch (placed.kind) {
    case 'unsent':
      return { status: 'unproven', reason: 'removed' }
    case 'edited':
      return { status: 'unproven', reason: 'edited' }
    case 'pending':
      return { status: 'timed_out', stage: 'submitted' }
    case 'refused':
      return { status: 'refused', reason: 'rejected_before_turn' }
    case 'none':
      return { status: 'unproven', reason: 'unattributed' }
    case 'shared':
    case 'turn':
      break
  }
  const sent = placed.kind === 'turn' ? placed : placed.turn
  if (!sent) {
    // Answered in some turn no record names: its end is no proof for this send.
    return { status: 'unproven', reason: 'shared_unattributed' }
  }
  const outcome = readAgentJournalTurnOutcome(sent.turn)
  const running = sent.turn.state === 'running'
  // A turn stopped on a question or permission for the person has not finished.
  const asking =
    (running && final) || outcome === 'success' ? await observed.asking(sent.itemId) : null
  if (running || asking) {
    return { status: 'timed_out', stage: 'turn_running', ...(asking ? { blockedOn: asking } : {}) }
  }
  switch (outcome) {
    case 'success':
    case 'failure':
    case 'cancellation':
      return {
        status: 'done',
        turnItemId: sent.itemId,
        turn: placed.kind === 'turn' ? 'own' : 'shared',
        outcome
      }
    case 'superseded':
      // Orca ended the record for a newer turn; that proves nothing about the agent's own end.
      return { status: 'unproven', reason: 'superseded' }
    case null:
      return {
        status: 'unproven',
        reason: sent.turn.state === 'completed' ? 'unread' : sent.turn.state
      }
  }
}

/** A direct send a restart recovered into a card shares the card's id: its card's current
 *  handoff, not the recovered original, is where it went. */
function currentHandoff(
  journal: AgentJournalSnapshot,
  operationId: string
): Pick<AgentJournalSnapshot, 'items' | 'submissions'> {
  const handedOff = journal.submissions.some(
    (entry) => entry.queuedMessageId === operationId && entry.clientMessageId !== operationId
  )
  return handedOff
    ? {
        items: journal.items,
        submissions: journal.submissions.filter((entry) => entry.clientMessageId !== operationId)
      }
    : journal
}
