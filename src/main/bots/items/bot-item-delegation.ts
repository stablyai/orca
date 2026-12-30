// Additive bot-to-bot delegation lineage stored in item_events.data (zero bot-items.sqlite
// write-floor bump). Direct user tasks, owner-reassigned items, and same-bot sibling chats return
// an empty chain.
import { botItemHandoffMailId } from '#shared/bots/items/bot-item-note-runs'
import { botItemEventAssignee } from '#shared/bots/items/bot-item-schema'
import type SyncDatabase from '../../sqlite/sync-database'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** Host-verified bot-to-bot delegation edge captured when an item is created or reassigned. */
export type BotItemDelegation = {
  handoffRequestId: string | null
  fromBotId: string
  fromChatId: string
  parentItemUid?: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified non-null non-array object above.
      (value as Record<string, unknown>)
    : null
}

export function parseBotItemDelegation(value: unknown): BotItemDelegation | null {
  const fields = asRecord(value)
  if (!fields) {
    return null
  }
  const fromBotId = typeof fields.fromBotId === 'string' ? fields.fromBotId : ''
  const fromChatId = typeof fields.fromChatId === 'string' ? fields.fromChatId : ''
  if (!fromBotId) {
    return null
  }
  const handoffRequestId =
    typeof fields.handoffRequestId === 'string' && fields.handoffRequestId
      ? fields.handoffRequestId
      : null
  const parentItemUid =
    typeof fields.parentItemUid === 'string' && fields.parentItemUid ? fields.parentItemUid : null
  return {
    handoffRequestId,
    fromBotId,
    fromChatId,
    ...(parentItemUid ? { parentItemUid } : {})
  }
}

/**
 * Reconstructs the bot-to-bot delegation stack recorded directly on an item's events, ordered
 * oldest-to-newest (so the last element is the immediate delegator).
 *
 * - An owner reassignment (`actor.kind === 'owner'`) or reassignment to owner clears all prior
 *   bot-to-bot delegation so the item behaves as a direct user task.
 * - Same-bot sibling chats (`fromBotId === initialOwnerBotId`) are never bot-to-bot delegation.
 */
export function readItemDelegationChain(
  db: SyncDatabase,
  eventColumns: string,
  item: BotItemRecord
): BotItemDelegation[] {
  const events: BotItemEventRecord[] = db
    .prepare(
      `SELECT ${eventColumns} FROM item_events
       WHERE item_uid = ? AND kind IN ('made', 'reassigned')
       ORDER BY id ASC`
    )
    .all(item.uid)
    .map(eventRecordOf)
  const firstReassign = events.find((event) => event.kind === 'reassigned')
  const firstFrom = firstReassign ? botItemEventAssignee(firstReassign.data.from) : null
  const madeOwnerBotId = firstFrom?.kind === 'bot' ? firstFrom.botId : item.ownerBotId
  const chain: BotItemDelegation[] = []
  for (const event of events) {
    if (event.kind === 'made') {
      const explicit = parseBotItemDelegation(event.data.delegation)
      if (explicit) {
        if (explicit.fromBotId !== madeOwnerBotId) {
          chain.push(explicit)
        }
      } else if (item.madeBy && item.madeBy.botId !== madeOwnerBotId) {
        chain.push({
          handoffRequestId: botItemHandoffMailId(item.uid),
          fromBotId: item.madeBy.botId,
          fromChatId: item.madeBy.chatId
        })
      }
      continue
    }
    if (event.kind === 'reassigned') {
      if (event.actor.kind === 'owner') {
        chain.length = 0
        continue
      }
      const to = botItemEventAssignee(event.data.to)
      if (to?.kind === 'owner') {
        chain.length = 0
        continue
      }
      if (event.actor.kind === 'bot' && to?.kind === 'bot' && to.botId !== event.actor.botId) {
        if (chain.length === 0) {
          const upstream = parseBotItemDelegation(event.data.upstreamDelegation)
          if (upstream && upstream.fromBotId !== event.actor.botId) {
            chain.push(upstream)
          }
        }
        chain.push({
          handoffRequestId: null,
          fromBotId: event.actor.botId,
          fromChatId: event.actor.chatId
        })
      }
    }
  }
  return chain
}
