// The row you opened, kept in the list while it isn't listed; an item that left Needs you stays only to anchor its reply.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { isBotDoneNeedingYou } from './activity-inbox'
import type { BotItemsByBot } from './activity-inbox-bot-item-reads'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { withOpenedEntry } from './activity-inbox-opened'

export function useActivityInboxOpenedEntry({
  listedEntries,
  opened,
  setOpened,
  popoverItemKey,
  countedBotsByKey,
  itemsByBot,
  allThreads,
  bots
}: {
  listedEntries: ActivityInboxEntry[]
  opened: ActivityInboxEntry | null
  setOpened: React.Dispatch<React.SetStateAction<ActivityInboxEntry | null>>
  popoverItemKey: string | null
  countedBotsByKey: ReadonlyMap<string, Bot>
  itemsByBot: BotItemsByBot
  allThreads: readonly AgentPaneThread[]
  bots: readonly Bot[]
}): {
  entries: ActivityInboxEntry[]
  /** The opened item is known to have left Needs you: only its open reply keeps its row. */
  openedItemLeft: boolean
} {
  const openedKey = opened?.key ?? null
  const itemBot = opened?.kind === 'item' ? opened.bot : null
  const botDone = useSyncExternalStore(
    subscribeToBotChanges,
    () => itemBot !== null && isBotDoneNeedingYou(itemBot)
  )
  // Not being listed is no proof: an offline host's or a paused bot's items come back.
  const openedItemLeft = useMemo(() => {
    if (!itemBot || listedEntries.some((entry) => entry.key === openedKey)) {
      return false
    }
    const botKey = botRefKey(itemBot)
    return botDone || (countedBotsByKey.has(botKey) && itemsByBot.get(botKey)?.current === true)
  }, [itemBot, openedKey, listedEntries, botDone, countedBotsByKey, itemsByBot])
  const dropped = openedItemLeft && popoverItemKey !== openedKey
  const entries = useMemo(
    () =>
      withOpenedEntry(
        listedEntries,
        dropped ? null : opened,
        allThreads,
        (thread) => botOfWorkspace(useAppStore.getState(), bots, thread.worktree),
        openedItemLeft
      ),
    [listedEntries, dropped, opened, allThreads, bots, openedItemLeft]
  )
  // Forgotten, so a later disconnect or pause can't bring the row back. After the commit, which hands its focus on.
  useEffect(() => {
    if (dropped) {
      // A row opened since that commit stays.
      setOpened((current) => (current === opened ? null : current))
    }
  }, [dropped, opened, setOpened])
  return { entries, openedItemLeft }
}
