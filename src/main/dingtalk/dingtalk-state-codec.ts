// Snapshot schema for the local DingTalk state file.
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const MAX_PER_CLIENT = 2_000

export const SeenMessage = lazyZodSchema(() =>
  z.object({ clientId: z.string(), msgId: z.string(), seenAt: z.number() })
)
export const SeenPerson = lazyZodSchema(() =>
  z.object({ clientId: z.string(), staffId: z.string(), nick: z.string(), lastSeenAt: z.number() })
)
export const Chat = lazyZodSchema(() =>
  z.object({
    clientId: z.string(),
    externalId: z.string(),
    kind: z.enum(['dm', 'group']),
    openConversationId: z.string(),
    staffId: z.string().optional(),
    title: z.string().optional(),
    updatedAt: z.number()
  })
)
export const PendingCard = lazyZodSchema(() =>
  z.object({
    clientId: z.string(),
    outTrackId: z.string(),
    externalId: z.string(),
    deliveryIds: z.array(z.string()),
    createdAt: z.number(),
    deliveredAt: z.number(),
    inputingAt: z.number().optional(),
    lastFrameAt: z.number().optional()
  })
)
export const SentParts = lazyZodSchema(() =>
  z.object({
    clientId: z.string(),
    answerDeliveryId: z.string(),
    parts: z.number(),
    at: z.number()
  })
)
export const Snapshot = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    seenMessages: z.array(SeenMessage),
    seenPeople: z.array(SeenPerson),
    chats: z.array(Chat),
    pendingCards: z.array(PendingCard),
    sentParts: z.array(SentParts)
  })
)

export type DingTalkSeenMessage = z.infer<typeof SeenMessage>
export type DingTalkSeenPerson = z.infer<typeof SeenPerson>
export type DingTalkChatRecord = z.infer<typeof Chat>
export type DingTalkPendingCard = z.infer<typeof PendingCard>
export type SentPartsRecord = z.infer<typeof SentParts>

export function capForClient<T extends { clientId: string }>(
  map: Map<string, T>,
  clientId: string,
  ageOf: (entry: T) => number
): void {
  const own = [...map].filter(([, entry]) => entry.clientId === clientId)
  if (own.length <= MAX_PER_CLIENT) {
    return
  }
  own.sort((a, b) => ageOf(b[1]) - ageOf(a[1]))
  for (const [key] of own.slice(MAX_PER_CLIENT)) {
    map.delete(key)
  }
}

export function deleteForClient(map: Map<string, { clientId: string }>, clientId: string): boolean {
  let changed = false
  for (const [key, entry] of map) {
    if (entry.clientId === clientId) {
      map.delete(key)
      changed = true
    }
  }
  return changed
}
