import { useEffect, useRef, useState } from 'react'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from '@/components/sidebar/worktree-list/navigation/bots-keyboard-cycle-entries'
import type { Bot } from '../../../../shared/bot-types'
import { botRowRevealPlan, botsListIsCyclable, planBotsCycleRows } from './bots-keyboard-cycle-rows'
import { openBotFromSidebar } from './BotRow'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'

type CycleBotEntry = { id: string; bot: Bot; home: { id: string } }

/**
 * Hands the Previous/Next workspace shortcut the Bots rows on screen, in order: each bot's home,
 * then the worker lines listed under it. Lines are read from the list itself at key press, as it
 * shows them under chats, folds and paging; a bot the virtual list hasn't mounted gives only its home.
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
    })),
    (entryKey) =>
      [
        ...(findEntryFrame(list, entryKey)?.querySelectorAll<HTMLElement>(
          '[data-bot-sidebar-line]'
        ) ?? [])
      ].map((line) => line.dataset.botSidebarLine ?? '')
  )
  return rows.map((row) => ({
    worktreeId: row.worktreeId,
    executionHostId: row.executionHostId,
    open:
      row.lineIdentity === null
        ? () => openBotFromSidebar(row.owner.bot, args.onOpenBot)
        : () => {
            args.onOpenBot()
            void activateWorktreeFromSidebar(row.worktreeId, row.executionHostId, {
              revealInSidebar: false
            })
            return true
          },
    reveal: () => revealRow(list, row.owner.entryKey, row.lineIdentity)
  }))
}

function findEntryFrame(list: HTMLElement, entryKey: string): Element | null {
  return list.querySelector(`[data-bot-sidebar-entry="${CSS.escape(entryKey)}"]`)
}

function findRow(list: HTMLElement, entryKey: string, lineIdentity: string | null): Element | null {
  const frame = findEntryFrame(list, entryKey)
  const row = lineIdentity
    ? frame?.querySelector(`[data-bot-sidebar-line="${CSS.escape(lineIdentity)}"]`)
    : frame
  return row?.querySelector('[data-worktree-card-surface]') ?? null
}

// A held key's previous step can still have its reveal frame queued; only the newest step's row may scroll.
let pendingRevealFrame: number | null = null

function revealRow(list: HTMLElement, entryKey: string, lineIdentity: string | null): void {
  if (pendingRevealFrame !== null) {
    cancelAnimationFrame(pendingRevealFrame)
    pendingRevealFrame = null
  }
  const row = findRow(list, entryKey, lineIdentity)
  const seek = botSidebarVirtualScrollers.get(list)
  const plan = botRowRevealPlan({ mounted: row !== null, canSeek: seek !== undefined })
  if (plan === 'reveal' && row) {
    revealElementInScrollContainer(list, row, 'auto')
  } else if (plan === 'jump-then-reveal' && seek?.(entryKey)) {
    // The jump mounts the entry; its row is revealed on the next frame, once it has laid out.
    pendingRevealFrame = requestAnimationFrame(() => {
      pendingRevealFrame = null
      const mounted = findRow(list, entryKey, lineIdentity)
      if (mounted) {
        revealElementInScrollContainer(list, mounted, 'auto')
      }
    })
  }
}
