import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { ConnectorMessageTiming } from '../../shared/connector-asker-prompt'
import {
  conversationPlaceText,
  type ConnectorSource,
  type ExternalConversationBot,
  type ExternalConversationLink,
  type SlackPlace
} from '../../shared/connectors/external-conversation-link'
import type {
  ConnectorAsker,
  ConnectorChoiceRef,
  ConnectorFailure
} from '../../shared/connectors/connector-cloud-contract'

export type ConversationKey = { source: ConnectorSource; externalId: string }

/** The delivery that opens a conversation's chat: whose it is, as the cloud stamped them. */
export type ConversationOpener = {
  key: ConversationKey
  asker?: ConnectorAsker
  memorySource?: string
}

export type ConversationPane = {
  conversation: ConversationKey
  worktreeId: string
  paneKey: string
  /** The requests the event's turn answers, as its journal names them (Feishu/Lark, and Telegram at a
   *  turn's end; never sent); [] for a turn opened elsewhere, absent when the journal can't be read. */
  answers?: readonly string[]
}

export function conversationPane(
  link: ExternalConversationLink,
  worktreeId: string
): ConversationPane {
  return {
    conversation: { source: link.source, externalId: link.externalId },
    worktreeId,
    paneKey: link.paneKey
  }
}

/** Where a chat's agent replies: its conversation and turn, the workspace it runs in, and the bot it speaks for. */
export type ReplyTarget = {
  key: ConversationKey
  turnId: number | null
  worktreeId: string
  /** The chat that replies. */
  sessionId?: string
  bot?: ExternalConversationBot
  /** Where its replies land, as a bot reads it. */
  place: string
  /** Validated Slack coordinates for opaque Slack links, when known. */
  slackPlace?: SlackPlace
  /** The delivery whose answer the running turn owes this conversation: its opener's stamp. */
  answerDeliveryId?: string
  /** `answerDeliveryId`, only when the running turn is proven to be the one that request opened. */
  provenRequest?: string
}

export function replyTargetOf(
  { link, workspace }: { link: ExternalConversationLink; workspace: { worktreeId: string } },
  turnId: number | null,
  // The running turn's opening message: only its own request names the answer a reply gives.
  opener?: AgentJournalRenderItem | null
): ReplyTarget {
  const body = opener?.body.kind === 'message' ? opener.body : undefined
  // A continuation answers under the claim's first request for this conversation.
  const stamp = [
    ...(body?.connectorDelivery ? [body.connectorDelivery] : []),
    ...(body?.connectorClaim?.origin ?? [])
  ].find(
    (entry) =>
      entry.conversation.source === link.source && entry.conversation.externalId === link.externalId
  )
  return {
    ...(stamp ? { answerDeliveryId: stamp.deliveryId } : {}),
    key: { source: link.source, externalId: link.externalId },
    turnId,
    worktreeId: workspace.worktreeId,
    sessionId: link.sessionId,
    ...(link.bot ? { bot: link.bot } : {}),
    ...(link.slackPlace ? { slackPlace: link.slackPlace } : {}),
    place: conversationPlaceText(link)
  }
}

export const CONNECTOR_REFUSALS = [
  'connectors_disabled',
  'agent_not_reachable',
  'disk_full',
  'unsupported_agent',
  'delivery_id_reused',
  'delivery_backlog_full',
  // An answer's: the prompt was answered or moved on, only Orca can answer it, or no such option.
  'prompt_not_pending',
  'prompt_unsupported',
  'option_not_offered',
  // Queued or held work a cancel settled before it was written.
  'conversation_cancelled',
  // A Stop pressed for a turn that is no longer the conversation's current one.
  'turn_not_running',
  // A start for a bot this Orca does not have, or one its owner paused.
  'bot_not_found',
  'bot_paused',
  // A send whose linked chat was deleted (CHAT_GONE_REFUSAL), to a cloud that then starts anew.
  'chat_gone',
  // A resume whose chat's newest turn no longer failed (NOT_FAILED_REFUSAL).
  'not_failed',
  // A Slack thread's mute or unmute that could not be saved to disk.
  'thread_mute_not_saved'
] as const
export type ConnectorRefusal = (typeof CONNECTOR_REFUSALS)[number]

/** accepted confirms the chat took the message, not that the agent acted on it. */
export type Delivery =
  /** `answered`: Orca said its own line to it, so no turn runs for it; `cleared`: and cleared the chat. */
  /** `command`: it was a command to the chat (`!compact`), no words for its agent. */
  | {
      outcome: 'accepted'
      inTurn?: true
      muted?: true
      answered?: true
      cleared?: true
      command?: true
    }
  | { outcome: 'refused'; reason: ConnectorRefusal; failure?: ConnectorFailure }
  | {
      outcome: 'unknown'
      reason: 'writer_failed' | 'replayed_after_restart'
    }

/** A delivered message: the text as an older Orca reads it, and on a bot's, who asked, where, what
 *  they wrote and what came before, which the agent reads instead. `note` follows either: the bot's
 *  automations the message also matches. `memorySource` labels an event no one asked through. */
export type ConnectorMessage = {
  text: string
  asker?: ConnectorAsker
  note?: string
  memorySource?: string
  /** When it was sent and how long it waited for this machine, from a cloud that says. */
  sent?: ConnectorMessageTiming
  /** The same person's later messages that waited with it, read in the same turn. */
  later?: ConnectorLaterText[]
  /** Admitted through the account's reply outbox, with the later deliveries it carries. */
  reply?: Pick<AgentJournalConnectorDelivery, 'account' | 'bindingId' | 'carried' | 'directedSlack'>
  /** Resume on a failed turn's status: delivered only while the chat it reaches still awaits it. */
  resume?: true
  /** A choice button pressed on a bot's Slack reply (its postId and 0-based choice index). */
  choice?: ConnectorChoiceRef
  /** Inline images already saved in this host's attachment store for the turn to see. */
  images?: readonly string[]
  /** Async question id this delivery answers; refused if closed before admission. */
  answerAsyncQuestionId?: string
  /** Forwarded words or a tag alone: a question it closes was not answered. */
  notAnAnswer?: true
  /** What the bot sent last before it, from outside its chat (connector-post-note). */
  sentBefore?: readonly SentPost[]
}

/** A post an app took; `id` names the message, `from` the chat that sent it. */
export const SentPostSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    botId: z.string(),
    text: z.string(),
    at: z.number(),
    from: z.string().optional()
  })
)
export type SentPost = z.infer<typeof SentPostSchema>

/** A later message as the turn takes it: its words as an older Orca reads them, and its asker. */
export type ConnectorLaterText = {
  text: string
  asker?: ConnectorAsker
  sent?: ConnectorMessageTiming
}

/** What a connector start carries: the bot's home and its agent, checked by the seam, and who asked. */
export type ConnectorStartInput = Pick<
  ConnectorMessage,
  'asker' | 'note' | 'sent' | 'later' | 'reply' | 'choice' | 'images' | 'notAnAnswer' | 'sentBefore'
> & {
  agent: string
  target: ExternalConversationBot
  prompt: string
}

export type ConversationStart = { conversation: ConversationKey; initial: Delivery }

export type Refused = Extract<Delivery, { outcome: 'refused' }>

export function refused(reason: ConnectorRefusal, failure?: ConnectorFailure): Refused {
  return { outcome: 'refused', reason, ...(failure ? { failure } : {}) }
}

// Encode the pair structurally to avoid collisions when IDs contain delimiters.
export function conversationId(key: ConversationKey): string {
  return JSON.stringify([key.source, key.externalId])
}
