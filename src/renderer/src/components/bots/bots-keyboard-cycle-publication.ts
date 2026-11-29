import { useEffect, useRef, useState } from 'react'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from '@/components/sidebar/worktree-list/navigation/bots-keyboard-cycle-entries'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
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
  // Search results cover the list only once a query is typed; an empty search leaves it showing.
  if (!args.listShown || !list || list.closest('[data-bot-sidebar-list-under-results]')) {
    return []
  }
  const result: BotsKeyboardCycleEntry[] = []
  for (const entry of args.entries) {
    result.push({
      worktreeId: folderWorkspaceKey(entry.home.id),
      executionHostId: entry.bot.hostId,
      open: () => openBotFromSidebar(entry.bot, args.onOpenBot),
      reveal: () => revealRow(list, entry.id, null)
    })
    const frame = list.querySelector(`[data-bot-sidebar-entry="${CSS.escape(entry.id)}"]`)
    for (const line of frame?.querySelectorAll<HTMLElement>('[data-bot-sidebar-line]') ?? []) {
      const identity = line.dataset.botSidebarLine ?? ''
      const worktreeId = getWorktreeIdFromHostIdentity(identity)
      // A line runs on its bot's computer unless it names another.
      const executionHostId =
        getExecutionHostIdFromWorktreeHostIdentity(identity) ?? entry.bot.hostId
      result.push({
        worktreeId,
        executionHostId,
        open: () => {
          args.onOpenBot()
          void activateWorktreeFromSidebar(worktreeId, executionHostId, { revealInSidebar: false })
          return true
        },
        reveal: () => revealRow(list, entry.id, identity)
      })
    }
  }
  return result
}

function findRow(list: HTMLElement, entryKey: string, lineIdentity: string | null): Element | null {
  const frame = list.querySelector(`[data-bot-sidebar-entry="${CSS.escape(entryKey)}"]`)
  const row = lineIdentity
    ? frame?.querySelector(`[data-bot-sidebar-line="${CSS.escape(lineIdentity)}"]`)
    : frame
  return row?.querySelector('[data-worktree-card-surface]') ?? null
}

function revealRow(list: HTMLElement, entryKey: string, lineIdentity: string | null): void {
  const row = findRow(list, entryKey, lineIdentity)
  if (row) {
    revealElementInScrollContainer(list, row, 'auto')
    return
  }
  // Past the virtual list's window: jump near the entry, then reveal its row once it mounts.
  if (botSidebarVirtualScrollers.get(list)?.(entryKey)) {
    requestAnimationFrame(() => {
      const mounted = findRow(list, entryKey, lineIdentity)
      if (mounted) {
        revealElementInScrollContainer(list, mounted, 'auto')
      }
    })
  }
}
