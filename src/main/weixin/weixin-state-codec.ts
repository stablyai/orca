// Schemas, v1 -> v2 migration and pruning for the Weixin state file.
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

/** A claimed inbound message is remembered this long, so a replayed poll neither wakes nor replies twice. */
export const WEIXIN_SEEN_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_SEEN_MESSAGES = 2_000

const ReplyBindingSchema = lazyZodSchema(() =>
  z.object({
    externalId: z.string().min(1),
    /** The inbound message this context answers (`m:<message_id>` or `c:<client_id>`). */
    messageKey: z.string().min(1),
    userId: z.string().min(1),
    contextToken: z.string().min(1),
    boundAt: z.number(),
    messageId: z.number()
  })
)

const AccountStateSchema = lazyZodSchema(() =>
  z.object({
    cursor: z.string(),
    seenMessageIds: z.record(z.string(), z.number()),
    /** Keyed by inbound message, so an answer takes its own message's context, not the newest. */
    bindings: z.record(z.string(), ReplyBindingSchema),
    pendingOwner: z
      .object({ userId: z.string().min(1), at: z.number(), name: z.string().optional() })
      .optional(),
    sessionPausedUntil: z.number().optional()
  })
)

export const WeixinPersistedStateSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(2), accounts: z.record(z.string(), AccountStateSchema) })
)

/** v1 keyed bindings by conversation: keep one per known message id, drop what can't be addressed. */
const V1PersistedStateSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    accounts: z.record(
      z.string(),
      z.object({
        cursor: z.string(),
        seenMessageIds: z.record(z.string(), z.number()),
        bindings: z.record(
          z.string(),
          z.object({
            externalId: z.string().min(1),
            userId: z.string().min(1),
            contextToken: z.string().min(1),
            boundAt: z.number(),
            messageId: z.number()
          })
        ),
        pendingOwner: z
          .object({ userId: z.string().min(1), at: z.number(), name: z.string().optional() })
          .optional(),
        sessionPausedUntil: z.number().optional()
      })
    )
  })
)

export type WeixinReplyBinding = z.infer<typeof ReplyBindingSchema>

export type WeixinPendingOwner = { userId: string; at: number; name?: string }

export type WeixinAccountState = {
  cursor: string
  seenMessageIds: Record<string, number>
  bindings: Record<string, WeixinReplyBinding>
  pendingOwner?: WeixinPendingOwner
  sessionPausedUntil?: number
}

export type WeixinPersistedState = { version: 2; accounts: Record<string, WeixinAccountState> }

export function emptyWeixinAccountState(): WeixinAccountState {
  return { cursor: '', seenMessageIds: {}, bindings: {} }
}

/** A v1 file is migrated, not thrown away: an unaddressable binding is dropped, claims are kept. */
export function migrateWeixinStateV1(parsedJson: unknown): WeixinPersistedState | null {
  const legacy = V1PersistedStateSchema.safeParse(parsedJson)
  if (!legacy.success) {
    return null
  }
  const migrated: Record<string, WeixinAccountState> = {}
  for (const [ilinkBotId, account] of Object.entries(legacy.data.accounts)) {
    const bindings: Record<string, WeixinReplyBinding> = {}
    for (const binding of Object.values(account.bindings)) {
      if (!binding.messageId) {
        continue
      }
      const messageKey = `m:${binding.messageId}`
      bindings[messageKey] = { ...binding, externalId: binding.externalId, messageKey }
    }
    migrated[ilinkBotId] = {
      cursor: account.cursor,
      seenMessageIds: account.seenMessageIds,
      bindings,
      ...(account.pendingOwner ? { pendingOwner: account.pendingOwner } : {}),
      ...(account.sessionPausedUntil ? { sessionPausedUntil: account.sessionPausedUntil } : {})
    }
  }
  return { version: 2, accounts: migrated }
}

export function pruneSeenMessages(
  seen: Record<string, number>,
  now: number
): Record<string, number> {
  const fresh = Object.entries(seen).filter(([, at]) => now - at < WEIXIN_SEEN_MESSAGE_TTL_MS)
  if (fresh.length <= MAX_SEEN_MESSAGES) {
    return Object.fromEntries(fresh)
  }
  fresh.sort((a, b) => b[1] - a[1])
  return Object.fromEntries(fresh.slice(0, MAX_SEEN_MESSAGES))
}
