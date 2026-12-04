import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { NATIVE_CHAT_AGENTS } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  CONNECTOR_SOURCES,
  SLACK_MIRROR_BLOCKS,
  SLACK_MIRROR_POST_STATES,
  type ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import { displaySlackMirrorKeys, storeSlackMirrorKeys } from './slack-mirror-link-keys'

// A terminal pane's link from an older Orca has no session and is skipped.
const ExternalConversationLinkSchema = lazyZodSchema(() =>
  z.object({
    source: z.enum(CONNECTOR_SOURCES),
    externalId: z.string(),
    sessionId: z.string().min(1),
    agent: z.enum(NATIVE_CHAT_AGENTS),
    paneKey: z.string(),
    bot: z.object({ kind: z.enum(['bot', 'bot-chat']), botId: z.string().min(1) }).optional(),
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
          error: z.string().max(64).optional(),
          clientMessageId: z.string().min(1).optional(),
          visibleItemId: z.string().min(1).optional(),
          firstAdmittedAs: z.string().min(1).optional(),
          edited: z.literal(true).optional(),
          replacePending: z.literal(true).optional(),
          deletePending: z.literal(true).optional()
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
    createdAt: z.number()
  })
)

// Cache only objects freshly constructed by ExternalConversationLinkSchema so raw caller inputs always validate.
const parsedLinkObjects = new WeakMap<object, ExternalConversationLink>()
const storedLinks = new WeakMap<ExternalConversationLink, ExternalConversationLink>()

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
  const link = parsed.data.source === 'slack' ? displaySlackMirrorKeys(parsed.data) : parsed.data
  parsedLinkObjects.set(link, link)
  if (link !== parsed.data) {
    storedLinks.set(link, parsed.data)
  }
  return link
}

export function externalConversationLinkForStorage(
  link: ExternalConversationLink
): ExternalConversationLink {
  const cached = storedLinks.get(link)
  if (cached) {
    return cached
  }
  const stored = link.source === 'slack' ? storeSlackMirrorKeys(link) : link
  storedLinks.set(link, stored)
  if (parsedLinkObjects.has(link)) {
    parsedLinkObjects.set(stored, link)
  }
  return stored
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
