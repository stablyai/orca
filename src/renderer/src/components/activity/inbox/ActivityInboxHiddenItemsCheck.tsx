// The bot list counts a bot's news, not whose chat it is in. Mounted by the rail only while a session is hidden and
// a bot has news: it reads those bots' items through the inbox's shared reader, to tell news only hidden chats hold.
import React, { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readBotNeedsYouOthersLast, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import {
  readBotItemsSeen,
  readBotItemsSeenVersion,
  subscribeBotItemsSeen
} from '@/lib/bot-items-seen'
import { recomputeOn } from '@/lib/recompute-on'
import type { Bot } from '#shared/bot-types'
import { ActivityInboxBotItemsReader } from './ActivityInboxBotRows'
import { botItemOthersLast } from './activity-inbox-bot-item-marks'
import { buildBotItemEntries, type BotItemsByBot } from './activity-inbox-bot-item-reads'
import {
  activityChatSessionKey,
  currentActivitySourceKeys,
  readActivitySessionRootsVersion,
  requestActivitySessionRoots,
  subscribeActivitySessionRoots
} from './activity-session-roots'
import { activityRowChats } from './activity-source-rows'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useBotsByKey } from './use-bots-by-key'

/** The reader holds the seen mark it opened with; this check outlives a visit, so what you've seen since counts. */
function withLatestSeen(itemsByBot: BotItemsByBot, botsByKey: ReadonlyMap<string, Bot>) {
  return new Map(
    Array.from(itemsByBot, ([key, state]) => {
      const bot = botsByKey.get(key)
      const seen = bot && state.seen !== null ? Math.max(state.seen, readBotItemsSeen(bot)) : null
      return [key, { ...state, seen }]
    })
  )
}

/** Whether the list read holds the bot's newest news. A failed read may also miss older news shown again since,
 *  such as an item unsnoozed on another device; a running one is judged again as it lands. */
function holdsNewestNews(itemsByBot: BotItemsByBot, key: string, bot: Bot): boolean {
  const state = itemsByBot.get(key)
  if (state?.failed) {
    return false
  }
  const newest = readBotNeedsYouOthersLast(bot)
  return newest === null
    ? state?.current === true
    : (state?.items ?? []).some((item) => botItemOthersLast(item) >= newest)
}

export default function ActivityInboxHiddenItemsCheck({
  botKeys,
  onQuiet
}: {
  /** The bots with news, joined by `\u0001`. */
  botKeys: string
  /** Told the bots whose every unread item is in a hidden chat, joined the same way. */
  onQuiet: (botKeys: string) => void
}): React.JSX.Element {
  const botsByKey = useBotsByKey(botKeys)
  const [itemsByBot, onItems] = useBotItemsByBot()
  const marks = useAppStoreKey('botItemActivityMarks')
  const hidden = useAppStoreKey('activityInboxHiddenSources')
  const seenVersion = useSyncExternalStore(subscribeBotItemsSeen, readBotItemsSeenVersion)
  const rootsVersion = useSyncExternalStore(
    subscribeActivitySessionRoots,
    readActivitySessionRootsVersion
  )
  const newestNews = useSyncExternalStore(subscribeToBotChanges, () =>
    Array.from(botsByKey.values(), readBotNeedsYouOthersLast).join()
  )
  const unread = useMemo(
    () =>
      recomputeOn([seenVersion], () =>
        buildBotItemEntries(withLatestSeen(itemsByBot, botsByKey), botsByKey, marks, null).filter(
          (entry) => !entry.read
        )
      ),
    [itemsByBot, botsByKey, marks, seenVersion]
  )
  useEffect(() => requestActivitySessionRoots(activityRowChats(unread)), [unread])
  const quiet = useMemo(
    () =>
      recomputeOn([rootsVersion, newestNews], () => {
        const keys = new Set(currentActivitySourceKeys(hidden))
        const loud = new Set<string>()
        const muted = new Set<string>()
        for (const { bot, item } of unread) {
          const isHidden = keys.has(activityChatSessionKey(item.chat.id))
          ;(isHidden ? muted : loud).add(botRefKey(bot))
        }
        return Array.from(botsByKey)
          .filter(
            ([key, bot]) =>
              muted.has(key) && !loud.has(key) && holdsNewestNews(itemsByBot, key, bot)
          )
          .map(([key]) => key)
          .join('\u0001')
      }),
    [unread, hidden, rootsVersion, newestNews, itemsByBot, botsByKey]
  )
  useEffect(() => onQuiet(quiet), [quiet, onQuiet])
  useEffect(() => () => onQuiet(''), [onQuiet])
  return (
    <>
      {[...botsByKey.values()].map((bot) => (
        <ActivityInboxBotItemsReader
          key={botRefKey(bot)}
          bot={bot}
          onItems={onItems}
          offerRetry={false}
          rereadHeld={false}
        />
      ))}
    </>
  )
}
