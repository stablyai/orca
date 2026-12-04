// While Activity is closed, a re-marked-unread item answered elsewhere would keep the rail's dot lit until the
// inbox next opened. Mounted by the rail only while such a mark exists: it reads just those bots' items, through
// the inbox's own shared reader, and prunes as the inbox would. It stays mounted while the inbox is open, holding
// the reads the inbox lands, so closing the inbox hands them over instead of re-reading each bot.
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { ActivityInboxBotItemsReader } from './ActivityInboxBotRows'
import { pruneBotItemMarks } from './activity-inbox-bot-item-reads'
import { readActivityInboxOpen, subscribeActivityInboxOpen } from './activity-inbox-open'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useListedUnreadAnswers } from './activity-inbox-listed-unread'

// Any catalog change gives a new bot list; the same selected bots keep the map, so the prune doesn't rerun.
function createSelectedBotsSelector() {
  let last = new Map<string, Bot>()
  return (allBots: readonly Bot[], botKeys: string): Map<string, Bot> => {
    const wanted = new Set(botKeys.split('\u0001'))
    const next = new Map<string, Bot>(
      allBots.flatMap((bot) => (wanted.has(botRefKey(bot)) ? [[botRefKey(bot), bot]] : []))
    )
    if (next.size !== last.size || [...next].some(([key, bot]) => last.get(key) !== bot)) {
      last = next
    }
    return last
  }
}

export default function ActivityInboxUnreadMarkPruner({
  botKeys
}: {
  /** The counted bots with an item re-marked unread, joined by `\u0001`. */
  botKeys: string
}): React.JSX.Element {
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const [selectBots] = useState(createSelectedBotsSelector)
  const botsByKey = useMemo(() => selectBots(allBots, botKeys), [selectBots, allBots, botKeys])
  const [itemsByBot, onItems] = useBotItemsByBot()
  // Whether each bot's Unread marks are on rows the dot counts, not only on snoozed or stale items.
  useListedUnreadAnswers(itemsByBot, botsByKey)
  const marks = useAppStore((s) => s.botItemActivityMarks)
  const inboxOpen = useSyncExternalStore(subscribeActivityInboxOpen, readActivityInboxOpen)
  useEffect(() => {
    // The open inbox prunes itself. Bots are enabled: the dot counts these bots only then.
    if (!inboxOpen) {
      pruneBotItemMarks(itemsByBot, botsByKey, marks, true)
    }
  }, [itemsByBot, botsByKey, marks, inboxOpen])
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
