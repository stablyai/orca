import { toast } from 'sonner'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessageDeleteResult
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionOptimisticMessage } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { handedOffQueuedMessageIds } from '../../../../../shared/agent-session/view/structured-agent-session-draft-hand-off'
import {
  queuedMessageCardContent,
  queuedMessageSteersIn,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { translate } from '@/i18n/i18n'
import type { AgentSessionSendResult } from '../../../../../shared/agent-session/agent-session-wire'
import { agentSessionWriteFailureText } from '../messages/notices/agent-session-write-notice-text'
import {
  findStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '../session/structured/delivery/structured-agent-session-pending-sends'
import {
  pendingStructuredAgentSessionSendSettlement,
  stopStructuredAgentSessionPendingSend
} from '../session/structured/delivery/structured-agent-session-message-sender'
import type { StructuredAgentSessionMutate } from '../session/structured/writes/use-structured-agent-session-mutate'

/** A send whose reply was lost stays unknown until the host records its id, as a row or a card. */
export function unconfirmedSendAwaitsHost(
  pending: readonly StructuredAgentSessionPendingSend[],
  queuedMessages: readonly AgentSessionQueuedMessage[] | null,
  submissions: readonly AgentJournalSubmission[]
): boolean {
  const unconfirmed = pending.filter((entry) => entry.phase === 'unconfirmed')
  if (unconfirmed.length === 0) {
    return false
  }
  const recorded = new Set([
    ...submissions.map((submission) => submission.clientMessageId),
    ...(queuedMessages ?? []).map((message) => message.messageId)
  ])
  return unconfirmed.some((entry) => !recorded.has(entry.clientMessageId))
}

export function sendingQueuedMessageCards(
  entries: readonly StructuredAgentSessionPendingSend[],
  chatAgent?: string
): QueuedMessageCard[] {
  return entries.map((entry, index) => ({
    messageId: entry.clientMessageId,
    // After every card the host holds, in send order.
    position: Number.MAX_SAFE_INTEGER - entries.length + index,
    ...queuedMessageCardContent(entry.body, chatAgent),
    state: 'waiting',
    hold: 'sending'
  }))
}

/** Host-owned cards and active queue requests stay out of transcript echoes; recorded sends remain until their row arrives. */
export function pendingSendsOutsideQueuedCards<
  Send extends {
    clientMessageId: string
    delivery?: 'queue-if-active'
    phase?: string
    uploadState?: 'uploading' | 'failed'
  }
>(pending: readonly Send[], heldIds: readonly string[], isWorking: boolean): readonly Send[] {
  const held = new Set(heldIds)
  const next = pending.filter(
    (entry) =>
      !held.has(entry.clientMessageId) &&
      !(
        isWorking &&
        entry.delivery === 'queue-if-active' &&
        entry.phase !== 'unconfirmed' &&
        entry.uploadState === undefined
      )
  )
  return next.length === pending.length ? pending : next
}

export function pendingQueueSendsOnTheirWay(
  pending: readonly StructuredAgentSessionPendingSend[],
  heldIds: readonly string[],
  isWorking: boolean,
  submissions: readonly AgentJournalSubmission[]
): StructuredAgentSessionPendingSend[] {
  if (!isWorking || pending.length === 0) {
    return []
  }
  const recorded = handedOffQueuedMessageIds(submissions)
  for (const id of heldIds) {
    recorded.add(id)
  }
  for (const submission of submissions) {
    recorded.add(submission.clientMessageId)
  }
  return pending.filter(
    (entry) =>
      entry.phase === 'sending' &&
      entry.uploadState === undefined &&
      entry.delivery === 'queue-if-active' &&
      !recorded.has(entry.clientMessageId)
  )
}

/** Steers the running turn has yet to take in read as sent messages, as when the host steers at once. */
export function steeringQueuedMessageEchoes(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  pending: readonly Pick<StructuredAgentSessionPendingSend, 'clientMessageId' | 'queuedAt'>[],
  session: { agentWorking: boolean; queuePaused: boolean }
): StructuredAgentSessionOptimisticMessage[] {
  const steering = (queuedMessages ?? []).filter((message) =>
    queuedMessageSteersIn(message, session)
  )
  if (steering.length === 0) {
    return []
  }
  const handedOff = handedOffQueuedMessageIds(
    submissions.filter((submission) => submission.dispatchState !== 'rejected')
  )
  const sentAt = new Map(pending.map((entry) => [entry.clientMessageId, entry.queuedAt]))
  return steering
    .filter((message) => !handedOff.has(message.messageId))
    .sort((left, right) => left.position - right.position)
    .map((message) => ({
      clientMessageId: message.messageId,
      body: message.body,
      queuedAt: sentAt.get(message.messageId) ?? null,
      phase: 'recorded',
      steers: true
    }))
}

type SendingQueuedCardDisposition = 'queued' | 'dispatched' | 'none'

/** Wait for an unacknowledged queued row's send to settle and report whether the host still holds a card. */
async function awaitSendingQueuedCardRecorded(args: {
  sessionId: string
  messageId: string
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  isCurrent: () => boolean
  unconfirmedKind: 'send' | 'command'
}): Promise<SendingQueuedCardDisposition> {
  const { cards, isCurrent, messageId, queuedMessages, sessionId, unconfirmedKind } = args
  const pendingSettlement = pendingStructuredAgentSessionSendSettlement(messageId)
  if (pendingSettlement) {
    const { disposition, outcome } = await pendingSettlement
    if (outcome === 'unconfirmed') {
      if (isCurrent()) {
        toast.error(agentSessionWriteFailureText({ kind: 'unconfirmed' }, unconfirmedKind))
      }
      return 'none'
    }
    if (outcome !== 'recorded') {
      return 'none'
    }
    return disposition === 'dispatched' ? 'dispatched' : 'queued'
  }
  if (!cards.some((card) => card.messageId === messageId && card.hold === 'sending')) {
    return 'queued'
  }
  const settled = findStructuredAgentSessionPendingSend(sessionId, messageId)
  if (settled?.phase === 'unconfirmed') {
    if (isCurrent()) {
      toast.error(agentSessionWriteFailureText({ kind: 'unconfirmed' }, unconfirmedKind))
    }
    return 'none'
  }
  if (settled?.phase === 'recorded') {
    return settled.recordedDisposition === 'dispatched' ? 'dispatched' : 'queued'
  }
  return queuedMessages?.some((message) => message.messageId === messageId) ? 'queued' : 'none'
}

export function alreadySentQueuedMessageNotice(): void {
  toast.error(
    translate('components.native-chat.queuedMessages.alreadySent', 'This message was already sent.')
  )
}

export async function sendQueuedMessageCard(args: {
  sessionId: string
  messageId: string
  sending: readonly StructuredAgentSessionPendingSend[]
  sendFingerprintCapable: boolean
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  isCurrent: () => boolean
  mutate: StructuredAgentSessionMutate | null
}): Promise<void> {
  const { messageId } = args
  // Bind Send to the visible draft before waiting for a pending send to settle.
  const body =
    args.queuedMessages?.find((card) => card.messageId === messageId)?.body ??
    args.sending.find((entry) => entry.clientMessageId === messageId)?.body
  const reviewed =
    args.sendFingerprintCapable && body
      ? { expectedBodyFingerprint: agentSessionSendBodyFingerprint(args.sessionId, body) }
      : {}
  if ((await awaitSendingQueuedCardRecorded({ ...args, unconfirmedKind: 'send' })) === 'queued') {
    await args.mutate?.<AgentSessionSendResult>(
      'agentSession.queuedMessageSend',
      'agentSession.queuedMessageSend',
      { messageId, ...reviewed }
    )
  }
}

export async function deleteQueuedMessageCard(args: {
  sessionId: string
  messageId: string
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  isCurrent: () => boolean
  mutate: StructuredAgentSessionMutate | null
}): Promise<void> {
  if (stopStructuredAgentSessionPendingSend(args.sessionId, args.messageId)) {
    return
  }
  const state = await awaitSendingQueuedCardRecorded({ ...args, unconfirmedKind: 'command' })
  if (state === 'dispatched') {
    if (args.isCurrent()) {
      alreadySentQueuedMessageNotice()
    }
    return
  }
  if (state !== 'queued') {
    return
  }
  const result = await args.mutate?.<AgentSessionQueuedMessageDeleteResult>(
    'agentSession.queuedMessageDelete',
    'agentSession.queuedMessageDelete',
    { messageId: args.messageId }
  )
  if (args.isCurrent() && result && !result.deleted && result.disposition === 'dispatched') {
    alreadySentQueuedMessageNotice()
  }
}
