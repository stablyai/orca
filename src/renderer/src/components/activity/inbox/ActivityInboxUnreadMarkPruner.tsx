// While Activity is closed, a re-marked-unread item answered elsewhere would keep the rail's dot lit until the
// inbox next opened. Mounted by the rail only while such a mark exists: it reads just those bots' items, through
// the inbox's own shared reader, and prunes as the inbox would. It stays mounted while the inbox is open, holding
// the reads the inbox lands, so closing the inbox hands them over instead of re-reading each bot.
import React, { useEffect, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botRefKey } from '@/lib/bot-hosts'
import { ActivityInboxBotItemsReader } from './ActivityInboxBotRows'
import { pruneBotItemMarks } from './activity-inbox-bot-item-reads'
import { readActivityInboxOpen, subscribeActivityInboxOpen } from './activity-inbox-open'
import { useBotItemsByBot } from './use-bot-items-by-bot'
import { useBotsByKey } from './use-bots-by-key'

export default function ActivityInboxUnreadMarkPruner({
  botKeys
}: {
  /** The counted bots with an item re-marked unread, joined by `\u0001`. */
  botKeys: string
}): React.JSX.Element {
  const botsByKey = useBotsByKey(botKeys)
  const [itemsByBot, onItems] = useBotItemsByBot()
  const marks = useAppStoreKey('botItemActivityMarks')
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
