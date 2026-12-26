// Agent-origin messages carry from outside fingerprints; absence identifies the person at the composer.

import * as z from 'zod'
import { normalizeAgentSessionConversationName } from '../conversation-naming/agent-session-conversation-name'
import { isOrcaSessionId, type OrcaSessionId } from '../identity/orca-session-address'
import type { OrchestrationPartyIdentity } from '../../orchestration/mailbox/orchestration-party-identity'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { AGENT_TYPE_MAX_LENGTH } from '../../agent-status/contracts/agent-status-field-normalization'
import {
  openEnum,
  salvagedField,
  salvagedOptional,
  salvagingArray
} from '../../validation/zod-salvage'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { botItemOwnerSchema, type BotItemOwner } from '../../bots/items/bot-item-owner'

/** Resolve senders through the storing host's orchestration mailbox address (dispatch:<id> for federation), never a pane key. */
export type AgentMessageSender = Readonly<{
  party: Omit<OrchestrationPartyIdentity, 'paneKey'>
  /** What Orca called the sender when it wrote, kept for when it is gone; null when it had none. */
  name: string | null
  /** Its agent when Orca wrote, so the card keeps its icon once the agent is gone; absent when unknown. */
  agent?: AgentType
  relation?: 'worker' | 'coordinator' | 'none'
  /** Mail finishing a connector conversation's ask (a report from a worker its turn started, or another
   *  bot's answer to a request it sent); it answers there. */
  toConversation?: true
  /** Connector delivery id of the request whose worker produced this report, when unanimous. */
  answerDeliveryId?: string
  /** `name` is the bot whose home the sender's chat is in; it outranks the chat's own live name. */
  bot?: true
  /** The paired computer the mail came from, by the name it gave; absent for this Orca's own senders. */
  host?: string
  /** That bot's avatar as its own Orca stores it, for a bot this Orca's catalog doesn't hold. */
  botAvatar?: string
  /** The sender's address on its own Orca, and that Orca's installation id once verified; without it
   *  nothing opens. */
  origin?: Readonly<{ address: string; verifiedHostId?: string }>
  /** That bot's id on its own computer, for matching it in the viewer's multi-host bot catalog. */
  botId?: string
  /** That computer's installation id, paired with `botId` to resolve the bot across hosts. */
  botHostId?: string
  /** Set on teammate/shared-host peer mail so it never resolves against the owner's bot catalog. */
  teammate?: true
}>

/** One orchestration message a notice points at: its record, and its sender's `senders` address. */
export type OrchestrationMailContent = Readonly<{
  subject: readonly [number, number]
  body?: readonly [number, number]
  payload?: readonly [number, number]
}>

export type OrchestrationMailMessage = Readonly<{
  messageId: string
  runId: string
  from: string
  /** Its sender's place in `senders`, written only when several of them share `from`'s address (a
   *  reused terminal). Host-written; absent from older hosts. */
  senderIndex?: number
  /** Exact field ranges in the canonical text; avoids duplicating large messages in bounded frames. */
  content?: OrchestrationMailContent
  /** Orca-authored item mail whose changes were all made by the owner; clears the outside-source
   *  bot memory tag only when every message on the notice carries it. Host-written. */
  ownerSourced?: true
  /** An escalation, a question or urgent-priority mail: goes in even while Codex writes. */
  urgent?: true
}>

/** "You have N orchestration messages": the pointer a terminal agent is typed, for a mailbox's
 *  unread mail, which the agent reads with `check`. */
export type OrchestrationMailNotice = Readonly<{
  message: 'mail-notice'
  mailbox: string
  dispatchId: string | null
  messages: readonly OrchestrationMailMessage[]
  /** Owning bot of Orca-authored item mail, distinct from transport `senders`. */
  itemOwner?: BotItemOwner
}>

/** A Dispatch's task, sent as the assignee's turn: the records it joins back to while they exist. */
export type OrchestrationTaskMessage = Readonly<{
  message: 'task'
  runId: string
  taskId: string
  dispatchId: string
}>

/** What Orca delivers for other agents, one shape per message kind. */
export type OrchestrationAgentMessage = OrchestrationMailNotice | OrchestrationTaskMessage

export type AgentMessageSource = Readonly<{
  kind: 'agent'
  /** Every distinct sender of the messages it carries, in mail order. */
  senders: readonly AgentMessageSender[]
  /** Null when this build cannot read the kind a newer one wrote; the senders still stand. */
  orchestration: OrchestrationAgentMessage | null
}>

/** The mail a message notices, if it is orchestration mail; a person's message, a Task, or a kind this
 *  build cannot read is not. */
export function orchestrationMailNotice(
  from: AgentMessageSource | undefined
): OrchestrationMailNotice | null {
  return from?.kind === 'agent' && from.orchestration?.message === 'mail-notice'
    ? from.orchestration
    : null
}

/** Mail or a Dispatch's Task: orchestration may take either back, and a failed turn lets both go first.
 *  Matched by name, since a stored card can carry a kind a newer build wrote. */
export function isOrchestrationMessage(
  from: AgentMessageSource | undefined
): from is AgentMessageSource & { orchestration: OrchestrationAgentMessage } {
  const message = from?.kind === 'agent' ? from.orchestration?.message : undefined
  return message === 'mail-notice' || message === 'task'
}

/** Persist only the source kind so restart/close retains human unsent cards; sender identities stay on the message body. */
export type AgentSessionMessageSource = Readonly<{ kind: 'user' | 'agent' }>

export const USER_MESSAGE_SOURCE: AgentSessionMessageSource = { kind: 'user' }

export const AGENT_MESSAGE_SOURCE: AgentSessionMessageSource = { kind: 'agent' }

/** A sender name as stored: bounded and flattened like a conversation name, never raw. */
export function agentMessageSenderName(value: unknown): string | null {
  return normalizeAgentSessionConversationName(value)
}

const orcaSessionIdSchema = lazyZodSchema(() =>
  z.custom<OrcaSessionId>((value) => typeof value === 'string' && isOrcaSessionId(value))
)

const contentRangeSchema = lazyZodSchema(() =>
  z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])
)
const mailContentSchema = lazyZodSchema(() =>
  z.object({
    subject: contentRangeSchema,
    body: contentRangeSchema.optional(),
    payload: contentRangeSchema.optional()
  })
)

const mailNoticeSchema = lazyZodSchema(() =>
  z.object({
    message: z.literal('mail-notice'),
    mailbox: z.string(),
    dispatchId: z.string().nullable(),
    messages: z.array(
      z.object({
        messageId: z.string(),
        runId: z.string(),
        from: z.string(),
        senderIndex: salvagedOptional('senderIndex', z.number().int().nonnegative()),
        content: salvagedOptional('content', mailContentSchema),
        urgent: salvagedOptional('urgent', z.literal(true)),
        ownerSourced: salvagedOptional('ownerSourced', z.literal(true))
      })
    ),
    itemOwner: salvagedOptional('itemOwner', botItemOwnerSchema)
  })
)

const taskSchema = lazyZodSchema(() =>
  z.object({
    message: z.literal('task'),
    runId: z.string(),
    taskId: z.string(),
    dispatchId: z.string()
  })
)

const senderSchema = lazyZodSchema(() =>
  z.object({
    party: z.object({
      address: z.string().min(1),
      terminalHandle: z.string().nullable(),
      orcaSessionId: orcaSessionIdSchema.nullable()
    }),
    // Any bounded string: a kind a newer build knows still draws as its first letter.
    agent: salvagedOptional('agent', z.string().min(1).max(AGENT_TYPE_MAX_LENGTH)),
    relation: salvagedOptional('relation', z.enum(['worker', 'coordinator', 'none'])),
    toConversation: salvagedOptional('toConversation', z.literal(true)),
    answerDeliveryId: salvagedOptional('answerDeliveryId', z.string().min(1)),
    bot: salvagedOptional('bot', z.literal(true)),
    host: salvagedOptional('host', z.string().transform(agentMessageSenderName).pipe(z.string())),
    botAvatar: salvagedOptional('botAvatar', z.string().min(1).max(200)),
    origin: salvagedOptional(
      'origin',
      z.object({
        address: z.string().min(1).max(500),
        verifiedHostId: salvagedOptional('verifiedHostId', z.string().min(1).max(200))
      })
    ),
    botId: salvagedOptional('botId', z.string().min(1).max(200)),
    botHostId: salvagedOptional('botHostId', z.string().min(1).max(200)),
    teammate: salvagedOptional('teammate', z.literal(true)),
    name: z.unknown().transform(agentMessageSenderName)
  })
)

// Parse separately so malformed senders or newer orchestration kinds never turn an agent message into a human message.
const sourceSchema = lazyZodSchema(() =>
  z.object({
    kind: openEnum(['agent'], 'agent'),
    senders: salvagedField('senders', salvagingArray(senderSchema), () => []),
    orchestration: salvagedOptional(
      'orchestration',
      z.discriminatedUnion('message', [mailNoticeSchema, taskSchema])
    ).transform((orchestration) => orchestration ?? null)
  })
)

/** The one reader of a stored or published `from`: undefined (the person's) when it is absent
 *  or not an agent's at all. */
export function readAgentMessageSource(value: unknown): AgentMessageSource | undefined {
  if (value === undefined) {
    return undefined
  }
  const parsed = sourceSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/** The senders a label names, and how many more it counts; one notice can carry many. */
export function agentMessageSendersShown(
  source: AgentMessageSource,
  limit = 3
): { shown: readonly AgentMessageSender[]; more: number } {
  return {
    shown: source.senders.slice(0, limit),
    more: Math.max(0, source.senders.length - limit)
  }
}
