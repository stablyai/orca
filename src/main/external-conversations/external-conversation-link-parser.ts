import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isValidCustomAcpAgentId } from '../../shared/acp/custom-acp-agent-id'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  CONNECTOR_SOURCES,
  SLACK_MIRROR_BLOCKS,
  SLACK_MIRROR_POST_STATES,
  type ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import { parseSlackPlace, SLACK_ID, SLACK_TS } from '../../shared/connectors/slack-mirror-state'

const ExternalConversationLinkAgentSchema = lazyZodSchema(() =>
  z
    .string()
    .refine(
      (value): value is ExternalConversationLink['agent'] =>
        isNativeChatAgent(value) || isValidCustomAcpAgentId(value),
      'Invalid external conversation agent'
    )
)

// A terminal pane's link from an older Orca has no session and is skipped.
const ExternalConversationLinkSchema = lazyZodSchema(() =>
  z.object({
    source: z.enum(CONNECTOR_SOURCES),
    appName: z.string().min(1).max(120).optional().catch(undefined),
    externalId: z.string(),
    slackPlace: z
      .object({
        teamId: z.string().regex(SLACK_ID),
        channelId: z.string().regex(SLACK_ID),
        threadTs: z.string().regex(SLACK_TS).nullable()
      })
      .refine((place) => place.channelId.startsWith('D') || place.threadTs !== null)
      .optional()
      .catch(undefined),
    slackPlaceChecked: z.literal(true).optional().catch(undefined),
    teamsChannel: z.literal(true).optional().catch(undefined),
    sessionId: z.string().min(1),
    startsOver: z.literal(true).optional().catch(undefined),
    earlierChats: z.array(z.string().min(1)).optional().catch(undefined),
    compacting: z
      .array(
        z.object({
          messageId: z.string().min(1),
          sessionId: z.string().min(1),
          deliveryId: z.string().min(1),
          account: z.string().min(1),
          bindingId: z.string().optional()
        })
      )
      .optional()
      .catch(undefined),
    agent: ExternalConversationLinkAgentSchema,
    agentSwitchFence: z.number().int().nonnegative().optional().catch(undefined),
    pendingAgentSwitch: z
      .object({
        agent: ExternalConversationLinkAgentSchema,
        baseFence: z.number().int().nonnegative().optional()
      })
      .optional()
      .catch(undefined),
    paneKey: z.string(),
    bot: z.object({ kind: z.enum(['bot', 'bot-chat']), botId: z.string().min(1) }).optional(),
    account: z.string().optional().catch(undefined),
    title: z.string().optional(),
    place: z.string().optional(),
    lastTurn: z.enum(['conversation', 'orca']).optional(),
    adoptedTurn: z.object({ itemId: z.string().min(1), at: z.number().positive() }).optional(),
    seenAt: z.number().nullable().optional(),
    // Mirror facts read loosely: a malformed one is dropped alone, never the link.
    opener: z
      .object({
        role: z.enum(['owner', 'member']),
        name: z.string().max(200).optional(),
        dm: z.literal(true).optional()
      })
      .optional()
      .catch(undefined),
    mirror: z.boolean().optional().catch(undefined),
    mirrorBlocked: z.enum(SLACK_MIRROR_BLOCKS).optional().catch(undefined),
    mirrorPosts: z
      .record(
        z.string(),
        z.object({
          state: z.enum(SLACK_MIRROR_POST_STATES),
          at: z.number(),
          error: z.string().max(64).optional()
        })
      )
      .optional()
      .catch(undefined),
    mirrorChosen: z.literal(true).optional().catch(undefined),
    mirrorExternal: z.boolean().optional().catch(undefined),
    mirrorHeld: z
      .array(z.object({ event: z.unknown(), waiting: z.array(z.string()) }))
      .optional()
      .catch(undefined),
    muted: z.literal(true).optional().catch(undefined),
    leaveLine: z.number().optional().catch(undefined),
    slackThread: z.string().optional().catch(undefined),
    createdAt: z.number()
  })
)

// Cache only objects freshly constructed by ExternalConversationLinkSchema so raw caller inputs always validate.
const parsedLinkObjects = new WeakMap<object, ExternalConversationLink>()

export function parseExternalConversationLink(entry: unknown): ExternalConversationLink | null {
  if (typeof entry === 'object' && entry !== null) {
    const cached = parsedLinkObjects.get(entry)
    if (cached) {
      return cached
    }
  }
  const parsed = ExternalConversationLinkSchema.safeParse(entry)
  if (!parsed.success) {
    return null
  }
  const link = parsed.data
  if (
    link.source === 'slack' &&
    !link.slackPlace &&
    link.slackThread &&
    !parseSlackPlace(link.externalId)
  ) {
    const place = parseSlackPlace(link.slackThread)
    if (place?.threadTs && !place.channelId.startsWith('D')) {
      link.slackPlace = place
      delete link.slackPlaceChecked
    }
  }
  delete link.slackThread
  parsedLinkObjects.set(link, link)
  return link
}

export function linksOf(value: unknown): ExternalConversationLink[] {
  if (!Array.isArray(value) || value.length === 0) {
    return []
  }
  const result: ExternalConversationLink[] = []
  for (const entry of value) {
    const parsed = parseExternalConversationLink(entry)
    if (parsed) {
      result.push(parsed)
    }
  }
  return result
}
