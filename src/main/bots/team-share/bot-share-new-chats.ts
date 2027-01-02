// Pair live starts and held deliveries by bot, account and first-message id.
import { z } from 'zod'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { hashCanonical } from '../../runtime/rpc/orchestration/mutations/orchestration-mutation-receipt'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const NEW_CHAT_FINGERPRINT = 'bot-share:new-chat'
const Opened = lazyZodSchema(() => z.object({ sessionId: z.string().min(1) }))

/** The owner uses null for their own list, distinct from every teammate account. */
type BotShareNewChatKey = {
  botId: string
  accountId: string | null
  newChatId: string
  list?: string
}

// Starts running in this process, so a live start and a held message at once open one chat.
const starting = new Map<string, Promise<string>>()

/** Retry the start after a crash so it can recover its own empty chat. */
export async function openBotShareNewChat(
  db: OrchestrationDb,
  key: BotShareNewChatKey,
  start: (recover: boolean, excludedSessionId?: string) => Promise<string>,
  keepExisting?: (sessionId: string) => Promise<boolean> | boolean
): Promise<string> {
  const parts = [key.botId, key.accountId, key.newChatId, ...(key.list ? [key.list] : [])]
  const identity = {
    callerFingerprint: NEW_CHAT_FINGERPRINT,
    requestId: JSON.stringify(parts),
    method: 'bots.session.start',
    payloadHash: hashCanonical(parts)
  }
  const running = starting.get(identity.requestId)
  if (running) {
    return await running
  }
  const begun = db.mutationReceipts.beginMutationReceipt(identity)
  const existing =
    begun.disposition === 'completed'
      ? Opened.safeParse(JSON.parse(begun.row.receipt ?? 'null')).data?.sessionId
      : undefined
  if (existing !== undefined && !keepExisting) {
    return existing
  }
  const run = (async () => {
    if (existing !== undefined && keepExisting && (await keepExisting(existing))) {
      return existing
    }
    let sessionId: string
    try {
      // Recover either a pending crash receipt or a replacement committed before receipt update.
      sessionId = await start(begun.disposition !== 'started', existing)
    } catch (error) {
      // A failed lookup after a crash must leave the earlier reservation recoverable.
      if (begun.disposition === 'started') {
        db.mutationReceipts.discardPendingMutationReceipt(
          identity.callerFingerprint,
          identity.requestId
        )
      }
      throw error
    }
    db.mutationReceipts.completeMutationReceipt({
      ...identity,
      receipt: JSON.stringify({ sessionId }),
      ...(existing !== undefined ? { expectedReceipt: begun.row.receipt } : {})
    })
    return sessionId
  })()
  starting.set(identity.requestId, run)
  try {
    return await run
  } finally {
    starting.delete(identity.requestId)
  }
}
