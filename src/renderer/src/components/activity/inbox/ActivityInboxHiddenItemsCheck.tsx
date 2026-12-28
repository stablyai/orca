// The bot list counts a bot's news, not whose chat it is in. Mounted by the rail only while a session is hidden and
// a bot has news: it reads those bots' items through the inbox's shared reader, to tell news only hidden chats hold.
import React, { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botRefKey } from '@/lib/bot-hosts'
import { readBotItemsSeenVersion, subscribeBotItemsSeen } from '@/lib/bot-items-seen'
import { recomputeOn } from '@/lib/recompute-on'
import { ActivityInboxBotItemsReader } from './ActivityInboxBotRows'
import { buildBotItemEntries } from './activity-inbox-bot-item-reads'
import {
  activityChatSessionKey,
  readActivitySessionRootsVersion,
  requestActivitySessionRoots,
  subscribeActivitySessionRoots
} from './activity-session-roots'
import { activityRowChats } from './activity-source-rows'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useBotsByKey } from './use-bots-by-key'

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
  const unread = useMemo(
    () =>
      recomputeOn([seenVersion], () =>
        buildBotItemEntries(itemsByBot, botsByKey, marks, null).filter((entry) => !entry.read)
      ),
    [itemsByBot, botsByKey, marks, seenVersion]
  )
  useEffect(() => requestActivitySessionRoots(activityRowChats(unread)), [unread])
  const quiet = useMemo(
    () =>
      recomputeOn([rootsVersion], () => {
        const keys = new Set(hidden)
        const loud = new Set<string>()
        const muted = new Set<string>()
        for (const { bot, item } of unread) {
          const isHidden = keys.has(activityChatSessionKey(item.chat.id))
          ;(isHidden ? muted : loud).add(botRefKey(bot))
        }
        return [...muted].filter((key) => !loud.has(key)).join('\u0001')
      }),
    [unread, hidden, rootsVersion]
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
