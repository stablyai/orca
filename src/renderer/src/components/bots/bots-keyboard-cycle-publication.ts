import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useSidebarKeyboardPreview } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from '@/components/sidebar/worktree-list/navigation/bots-keyboard-cycle-entries'
import type { Bot } from '../../../../shared/bot-types'
import { botsListIsCyclable, planBotsCycleRows } from './bots-keyboard-cycle-rows'
import { openBotFromSidebar } from './BotRow'

type CycleBotEntry = { id: string; bot: Bot; home: { id: string } }
/** Only bots are stops; group and squad headers are skipped. */
type CycleListEntry = ({ kind: 'bot' } & CycleBotEntry) | { kind: 'group' | 'squad' }

/**
 * Hands the Previous/Next workspace shortcut the Bots rows on screen, in order: one per bot, read
 * at key press so folds, search and reordering apply. Worker lines under a bot are not stops.
 */
export function useBotsKeyboardCyclePublication(args: {
  entries: readonly CycleListEntry[]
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
  entries: readonly CycleListEntry[]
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
    args.entries
      .flatMap((entry) => (entry.kind === 'bot' ? [entry] : []))
      .map((entry) => ({
        entryKey: entry.id,
        homeId: entry.home.id,
        hostId: entry.bot.hostId,
        bot: entry.bot
      }))
  )
  // A home the store doesn't hold (its server away, a shared agent not listed yet) can't open now,
  // and the row's open reports success before that settles, so it is no stop: neither a press nor a
  // held key's preview lands on it.
  const { getKnownWorktreeById } = useAppStore.getState()
  return rows
    .filter((row) => getKnownWorktreeById(row.worktreeId, row.executionHostId) !== undefined)
    .map((row) => ({
      entryKey: row.owner.entryKey,
      worktreeId: row.worktreeId,
      executionHostId: row.executionHostId,
      open: () => openBotFromSidebar(row.owner.bot, args.onOpenBot)
    }))
}

/**
 * Which bot row lights. A held key previews a row before it opens, as in Projects: the preview
 * stands for the open workspace, so only the previewed row is highlighted.
 */
export function useBotsActiveHome(activeWorkspaceId: string | null): {
  keyboardPreview: ReturnType<typeof useSidebarKeyboardPreview>
  isActiveHome: (bot: Bot, homeId: string) => boolean
} {
  const keyboardPreview = useSidebarKeyboardPreview()
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId ?? null)
  const isActiveHome = (bot: Bot, homeId: string): boolean => {
    const key = folderWorkspaceKey(homeId)
    // The same home id on two computers is two rows, and only the open one's computer lights. An
    // activation that recorded no computer can't tell them apart, so it lights both, as before.
    return keyboardPreview
      ? keyboardPreview.worktreeId === key && keyboardPreview.executionHostId === bot.hostId
      : activeWorkspaceId === key && (activeHostId === null || activeHostId === bot.hostId)
  }
  return { keyboardPreview, isActiveHome }
}
