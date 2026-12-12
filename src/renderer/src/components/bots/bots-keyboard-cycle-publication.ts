import { useEffect, useRef, useState } from 'react'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from '@/components/sidebar/worktree-list/navigation/bots-keyboard-cycle-entries'
import type { Bot } from '../../../../shared/bot-types'
import { botsListIsCyclable, planBotsCycleRows } from './bots-keyboard-cycle-rows'
import { openBotFromSidebar } from './BotRow'

type CycleBotEntry = { id: string; bot: Bot; home: { id: string } }

/**
 * Hands the Previous/Next workspace shortcut the Bots rows on screen, in order: one per bot, read
 * at key press so folds, search and reordering apply. Worker lines under a bot are not stops.
 */
export function useBotsKeyboardCyclePublication(args: {
  entries: readonly CycleBotEntry[]
  listRef: React.RefObject<HTMLDivElement | null>
  /** The list is unfolded and has rows. */
  listShown: boolean
  onOpenBot: () => void
}): void {
  const [owner] = useState(() => Symbol('bots-keyboard-cycle'))
  const latest = useRef(args)
  useEffect(() => {
    latest.current = args
  })
  useEffect(() => {
    publishBotsKeyboardCycleEntries(owner, () => readCycleEntries(latest.current))
    return () => clearBotsKeyboardCycleEntries(owner)
  }, [owner])
}

function readCycleEntries(args: {
  entries: readonly CycleBotEntry[]
  listRef: React.RefObject<HTMLDivElement | null>
  listShown: boolean
  onOpenBot: () => void
}): BotsKeyboardCycleEntry[] {
  const list = args.listRef.current
  const cyclable = botsListIsCyclable({
    shown: args.listShown,
    mounted: list !== null,
    underSearchResults: list?.closest('[data-bot-sidebar-list-under-results]') != null
  })
  if (!cyclable || !list) {
    return []
  }
  const rows = planBotsCycleRows(
    args.entries.map((entry) => ({
      entryKey: entry.id,
      homeId: entry.home.id,
      hostId: entry.bot.hostId,
      bot: entry.bot
    }))
  )
  return rows.map((row) => ({
    entryKey: row.owner.entryKey,
    worktreeId: row.worktreeId,
    executionHostId: row.executionHostId,
    open: () => openBotFromSidebar(row.owner.bot, args.onOpenBot)
  }))
}
