import React, { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botRefKey } from '@/lib/bot-hosts'
import {
  readBotItemsSeen,
  readBotItemsSeenVersion,
  subscribeBotItemsSeen
} from '@/lib/bot-items-seen'
import { recomputeOn } from '@/lib/recompute-on'
import { useFailedBotNeedsYouItemsReads } from '@/components/bots/hosts/use-bot-needs-you-items'
import type { Bot } from '#shared/bot-types'
import { ActivityInboxBotItemsReader } from './ActivityInboxBotRows'
import { buildBotItemEntries, type BotItemsByBot } from './activity-inbox-bot-item-reads'
import { activityBotChatSessionKey } from './activity-source-keys'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useBotsByKey } from './use-bots-by-key'
import { setActivityInboxLoudBotKeys } from './use-activity-inbox-dot'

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

/** Which bots with news in hidden chats also have news Activity shows; a failed read counts as news. */
export default function ActivityInboxHiddenItemsCheck({
  botKeys
}: {
  botKeys: string
}): React.JSX.Element {
  const botsByKey = useBotsByKey(botKeys)
  const [itemsByBot, onItems] = useBotItemsByBot()
  const marks = useAppStoreKey('botItemActivityMarks')
  const hiddenKeys = useAppStoreKey('activityInboxHiddenSources')
  const seenVersion = useSyncExternalStore(subscribeBotItemsSeen, readBotItemsSeenVersion)
  const failedKeys = useFailedBotNeedsYouItemsReads(botsByKey)
  const loud = useMemo(
    () =>
      recomputeOn([seenVersion], () => {
        const hidden = new Set(hiddenKeys)
        const failed = new Set(failedKeys.split('\u0001'))
        const shown = new Set<string>()
        const muted = new Set<string>()
        const unread = buildBotItemEntries(
          withLatestSeen(itemsByBot, botsByKey),
          botsByKey,
          marks,
          null
        ).filter((entry) => !entry.read)
        for (const { bot, item } of unread) {
          const isHidden = hidden.has(activityBotChatSessionKey(bot, item.chat.id))
          ;(isHidden ? muted : shown).add(botRefKey(bot))
        }
        return Array.from(botsByKey)
          .filter(
            ([key]) =>
              failed.has(key) ||
              (itemsByBot.get(key)?.landed === true && (shown.has(key) || !muted.has(key)))
          )
          .map(([key]) => key)
          .join('\u0001')
      }),
    [itemsByBot, botsByKey, marks, hiddenKeys, seenVersion, failedKeys]
  )
  useEffect(() => setActivityInboxLoudBotKeys(loud), [loud])
  useEffect(() => () => setActivityInboxLoudBotKeys(''), [])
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
