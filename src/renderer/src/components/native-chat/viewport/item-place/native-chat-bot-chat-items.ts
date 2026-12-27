// What the item switcher lists: this chat's items, then those of the bot's other chats, each chat's in
// the groups and order the bot's Items tab has.
import {
  BOT_ITEM_GROUP_IDS,
  botItemInChats,
  groupBotItems,
  isBotItemUnseen,
  type BotItemGroupId
} from '#shared/bots/bot-item-groups'
import { isOpenBotItemStatus, type BotItem } from '#shared/bots/items/bot-items'
import type { NativeChatBotTurnItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import type { NativeChatItemMention } from '../../conversation/slots/native-chat-item-runs'

export type NativeChatItemRow = {
  key: string
  /** Null for an item the bot's own list doesn't have, which only the chat names. */
  item: BotItem | null
  /** Where the transcript is about it; null while nothing here is. */
  mention: NativeChatItemMention | null
  unseen: boolean
}

export type NativeChatItemGroup = { id: BotItemGroupId; rows: readonly NativeChatItemRow[] }

export type NativeChatBotChatItems = {
  own: readonly NativeChatItemGroup[]
  /** Every other chat with open items, the latest active first. */
  others: readonly {
    chatId: string
    chat: Pick<BotItem['chat'], 'kind' | 'title'>
    groups: readonly NativeChatItemGroup[]
  }[]
}

/** The bot's list as last read; it has every open item, and closed ones by page. */
export type NativeChatBotItemList = {
  botId: string
  items: readonly BotItem[]
  seenEventId: string
  staleDays: number | null
}

/** A link names an item by number alone, and another bot's items count from one too. */
export const isNativeChatItemMentionOf = (
  mention: NativeChatBotTurnItem,
  item: { uid: string; number: number }
): boolean => mention.uid === item.uid || (!mention.ownerBotId && mention.number === item.number)

/** Whether an item the chat names is open: as the bot's list has it, else as the chat last said. */
export function isNativeChatItemOpen(
  mention: NativeChatBotTurnItem,
  list: NativeChatBotItemList | null
): boolean {
  const listed = list?.items.find((item) => isNativeChatItemMentionOf(mention, item))
  if (listed) {
    return isOpenBotItemStatus(listed.status)
  }
  if (list && (mention.ownerBotId ?? list.botId) === list.botId) {
    return false
  }
  return mention.status === null || isOpenBotItemStatus(mention.status)
}

const isInChat = (item: BotItem, sessionId: string, homeChatId: string | null): boolean =>
  // A deleted chat's items are answered from the Home Chat.
  (item.chat.gone && homeChatId ? homeChatId : item.chat.id) === sessionId ||
  botItemInChats(item, [sessionId])

/** Whether a chat has an open item, said anything about or not. */
export const hasOpenNativeChatItem = (
  list: NativeChatBotItemList | null,
  sessionId: string | null,
  homeChatId: string | null
): boolean =>
  sessionId !== null &&
  (list?.items.some(
    (item) => isOpenBotItemStatus(item.status) && isInChat(item, sessionId, homeChatId)
  ) ??
    false)

export function nativeChatBotChatItems({
  list,
  mentions,
  sessionId,
  homeChatId,
  now
}: {
  list: NativeChatBotItemList | null
  mentions: readonly NativeChatItemMention[]
  sessionId: string
  homeChatId: string | null
  now: number
}): NativeChatBotChatItems {
  const items = list?.items ?? []
  const mentionOf = new Map<string, NativeChatItemMention>()
  const unlisted: NativeChatItemMention[] = []
  for (const mention of mentions) {
    const item = items.find((listed) => isNativeChatItemMentionOf(mention.item, listed))
    if (item) {
      mentionOf.set(item.uid, mention)
    } else {
      unlisted.push(mention)
    }
  }
  const own: BotItem[] = []
  const byChat = new Map<string, BotItem[]>()
  for (const item of items) {
    if (mentionOf.has(item.uid)) {
      own.push(item)
    } else if (!isOpenBotItemStatus(item.status)) {
      // Closed items come by page, so only those with a place here are a whole list.
      continue
    } else if (isInChat(item, sessionId, homeChatId)) {
      own.push(item)
    } else {
      const chatId = item.chat.gone && homeChatId ? homeChatId : item.chat.id
      byChat.set(chatId, [...(byChat.get(chatId) ?? []), item])
    }
  }
  const groupsOf = (
    chatItems: readonly BotItem[],
    extra: readonly NativeChatItemMention[] = []
  ): NativeChatItemGroup[] => {
    const { staleDays = null, seenEventId = '' } = list ?? {}
    const grouped = groupBotItems(chatItems, staleDays, now, seenEventId)
    const extraIn = (id: BotItemGroupId) =>
      extra.filter(({ item }) =>
        isNativeChatItemOpen(item, list) ? (item.status ?? 'working') === id : id === 'closed'
      )
    return BOT_ITEM_GROUP_IDS.map((id) => ({
      id,
      rows: [
        ...grouped[id].map((item) => ({
          key: item.uid,
          item,
          mention: mentionOf.get(item.uid) ?? null,
          unseen: isBotItemUnseen(item, seenEventId)
        })),
        ...extraIn(id).map((mention) => ({
          key: mention.item.uid,
          item: null,
          mention,
          unseen: false
        }))
      ]
    })).filter(({ rows }) => rows.length > 0)
  }
  const latest = (chatItems: readonly BotItem[]): number =>
    Math.max(...chatItems.map(({ lastActivityAt }) => lastActivityAt))
  return {
    own: groupsOf(own, unlisted),
    others: [...byChat]
      .sort(([, a], [, b]) => latest(b) - latest(a))
      .map(([chatId, chatItems]) => ({
        chatId,
        chat:
          chatId === homeChatId
            ? { kind: 'home', title: null }
            : { kind: chatItems[0]?.chat.kind ?? 'chat', title: chatItems[0]?.chat.title ?? null },
        groups: groupsOf(chatItems)
      }))
  }
}

/** How many a chat's header counts: its open items. */
export const openNativeChatItemCount = (groups: readonly NativeChatItemGroup[]): number =>
  groups.reduce((sum, { id, rows }) => (id === 'closed' ? sum : sum + rows.length), 0)
