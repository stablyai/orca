import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  scheduleBotsKeyboardCycleReveal,
  type BotsKeyboardCycleEntry
} from '@/components/sidebar/worktree-list/navigation/bots-keyboard-cycle-entries'
import { readSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { isSidebarCycleOriginCurrent } from '@/components/sidebar/worktree-list/navigation/sidebar-section-keyboard-cycle'
import type { Bot } from '../../../../shared/bot-types'
import { botRowRevealPlan, botsListIsCyclable, planBotsCycleRows } from './bots-keyboard-cycle-rows'
import { openBotFromSidebar } from './BotRow'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'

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
    worktreeId: row.worktreeId,
    executionHostId: row.executionHostId,
    open: () => openBotFromSidebar(row.owner.bot, args.onOpenBot),
    reveal: () => revealRow(list, row.owner.entryKey)
  }))
}

function findEntryFrame(list: HTMLElement, entryKey: string): Element | null {
  return list.querySelector(`[data-bot-sidebar-entry="${CSS.escape(entryKey)}"]`)
}

function findRow(list: HTMLElement, entryKey: string): Element | null {
  return findEntryFrame(list, entryKey)?.querySelector('[data-worktree-card-surface]') ?? null
}

function revealRow(list: HTMLElement, entryKey: string): void {
  const row = findRow(list, entryKey)
  const seek = botSidebarVirtualScrollers.get(list)
  const plan = botRowRevealPlan({ mounted: row !== null, canSeek: seek !== undefined })
  if (plan === 'reveal' && row) {
    revealElementInScrollContainer(list, row, 'auto')
  } else if (plan === 'jump-then-reveal') {
    const origin = readSidebarCycleOrigin(useAppStore.getState())
    if (seek?.(entryKey)) {
      // The jump mounts the entry before the next frame aligns it in the sidebar.
      scheduleBotsKeyboardCycleReveal(() => {
        if (
          !list.isConnected ||
          !isSidebarCycleOriginCurrent(origin, readSidebarCycleOrigin(useAppStore.getState()))
        ) {
          return
        }
        const mounted = findRow(list, entryKey)
        if (mounted) {
          revealElementInScrollContainer(list, mounted, 'auto')
        }
      })
    }
  }
}
