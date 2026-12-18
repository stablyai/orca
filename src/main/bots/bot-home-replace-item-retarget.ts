// When Home Chat is replaced (`bot new-chat`), open items still name the old chat_id. Move them
// onto the new Home so owner answers wake the live session instead of mailing the retired one.
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotItemRecord } from './bot-items-schema'

const NOTICE_ITEM_LIMIT = 10

/** Retargets this bot's open items from `fromChatIds` onto `toChatId`; returns those items for the
 *  replacement notice (empty when none moved or the store is unavailable). */
export async function retargetOpenItemsAfterHomeReplace(
  rt: OrcaRuntimeService,
  bot: Pick<Bot, 'id'>,
  fromChatIds: readonly string[],
  toChatId: string
): Promise<{ items: BotItemRecord[]; totalItems: number }> {
  const empty = { items: [] as BotItemRecord[], totalItems: 0 }
  const itemsStore = await rt.botItems?.existingStore?.().catch(() => null)
  if (!itemsStore) {
    return empty
  }
  const moved = await itemsStore
    .retargetOpenChats(bot.id, fromChatIds, toChatId)
    .catch((error: unknown) => {
      console.warn('[bots] could not retarget open items to the new Home Chat', error)
      return 0
    })
  if (moved <= 0) {
    return empty
  }
  const listed = await itemsStore
    .openInChats(bot.id, [toChatId], NOTICE_ITEM_LIMIT)
    .catch(() => null)
  const items = listed?.items ?? []
  // Desktop item lists otherwise keep the pre-retarget chat_id until the next write notify.
  if (items.length > 0) {
    rt.botItems?.changed?.(items)
  }
  return {
    items,
    totalItems: listed?.total ?? moved
  }
}
