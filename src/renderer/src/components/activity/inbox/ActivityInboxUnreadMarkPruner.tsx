// While Activity is closed, a re-marked-unread item answered elsewhere would keep the rail's dot lit until the
// inbox next opened. Mounted by the rail only while such a mark exists: it reads just those bots' items, through
// the inbox's own shared reader, and prunes as the inbox would.
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { ActivityInboxBotItemsReader, type BotItemsNeedingYou } from './ActivityInboxBotRows'
import {
  pruneBotItemMarks,
  withBotItemsNeedingYou,
  type BotItemsByBot
} from './activity-inbox-bot-item-reads'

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
  const [itemsByBot, setItemsByBot] = useState<BotItemsByBot>(() => new Map())
  const onItems = useCallback((key: string, value: BotItemsNeedingYou | undefined) => {
    setItemsByBot((previous) => withBotItemsNeedingYou(previous, key, value))
  }, [])
  const marks = useAppStore((s) => s.botItemActivityMarks)
  useEffect(() => {
    // Bots are enabled: the dot counts these bots only then.
    pruneBotItemMarks(itemsByBot, botsByKey, marks, true)
  }, [itemsByBot, botsByKey, marks])
  return (
    <>
      {[...botsByKey.values()].map((bot) => (
        <ActivityInboxBotItemsReader
          key={botRefKey(bot)}
          bot={bot}
          onItems={onItems}
          offerRetry={false}
        />
      ))}
    </>
  )
}
