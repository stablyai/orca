import type { AgentJournalTypedBy } from '../../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessageUpdateResult } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  agentSessionMessagePayload,
  agentSessionSendBodyFingerprint
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  queuedMessageWithEdit,
  type QueuedMessageEdit
} from '../../../../shared/native-chat/input/queued-messages/queued-message-edit'
import {
  botItemMailOwner,
  normalizeBotItemOwner,
  type BotItemOwner
} from '../../../../shared/bots/bot-item-owner'
import { isUnsettledQueuedMessage, type QueuedMessageRow } from './queued-message-table'

export type QueuedMessageUpdate = QueuedMessageEdit & {
  messageId: string
  expectedBodyFingerprint: string
  /** Where the edit was typed, from its transport; the changed card keeps no earlier stamp. */
  typedBy?: AgentJournalTypedBy
  /** Host-resolved owning bot for a legacy item-mail card missing `from.orchestration.itemOwner`. */
  itemOwner?: BotItemOwner
}

/** Accept canonical fingerprints and older-client fingerprints that hashed top-level `body.itemOwner`. */
export function matchesQueuedMessageBodyFingerprint(
  sessionId: string,
  body: AgentJournalMessageItem,
  canonicalFingerprint: string,
  expectedFingerprint: string
): boolean {
  if (canonicalFingerprint === expectedFingerprint) {
    return true
  }
  return (
    body.itemOwner !== undefined &&
    structuredAgentSessionPayloadFingerprint({
      method: 'agentSession.send',
      sessionId,
      fields: {
        body: { ...agentSessionMessagePayload(body), itemOwner: body.itemOwner }
      }
    }) === expectedFingerprint
  )
}

/** A user edit: reconcile lost replies before CAS, then durably attribute changed content to the user. */
export function queuedMessageUpdateDecision(
  row: QueuedMessageRow | null,
  sessionId: string,
  input: QueuedMessageUpdate,
  readsImageCards = true
):
  | AgentSessionQueuedMessageUpdateResult
  | {
      status: 'ready'
      body: AgentJournalMessageItem
      previous: AgentJournalMessageItem
      fingerprint: string
    } {
  const { messageId } = input
  if (!row || !isUnsettledQueuedMessage(row)) {
    const disposition = !row ? 'missing' : row.state === 'dispatched' ? 'dispatched' : 'withdrawn'
    return { status: 'gone', messageId, disposition }
  }
  const edited = queuedMessageWithEdit(row.body, input)
  // Clients unable to display image cards must not create them.
  if (!edited.ok || (!readsImageCards && (input.images?.length ?? 0) > 0)) {
    return { status: 'not-editable', messageId }
  }
  const fingerprint = agentSessionSendBodyFingerprint(sessionId, edited.body)
  if (row.fingerprint === fingerprint) {
    return { status: 'unchanged', messageId, fingerprint }
  }
  if (
    !matchesQueuedMessageBodyFingerprint(
      sessionId,
      row.body,
      row.fingerprint,
      input.expectedBodyFingerprint
    )
  ) {
    return { status: 'changed', messageId }
  }
  const preservedItemOwner =
    botItemMailOwner(row.body.from) ??
    (row.body.itemOwner
      ? normalizeBotItemOwner(row.body.itemOwner.botId, row.body.itemOwner.name)
      : null) ??
    (input.itemOwner ? normalizeBotItemOwner(input.itemOwner.botId, input.itemOwner.name) : null)
  const { from: _sender, typedBy: _typedBefore, ...body } = edited.body
  return {
    status: 'ready',
    body: {
      ...body,
      ...(preservedItemOwner ? { itemOwner: preservedItemOwner } : {}),
      ...(input.typedBy ? { typedBy: input.typedBy } : {})
    },
    previous: row.body,
    fingerprint
  }
}
