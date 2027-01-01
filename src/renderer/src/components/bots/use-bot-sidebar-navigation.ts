// Previous / next bot through the app keyboard router, in Bots sidebar order. Like worktree
// navigation, it stays out of text fields and overlays and never acts on a hidden list.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { listHiddenByRailPage } from '@/components/app-rail/app-rail-navigation'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingActionId } from '#shared/keybindings/types'
import {
  resolveSteppedBotIndex,
  type BotNavigationEntry
} from '#shared/bots/bot-sidebar-navigation'
import type { BotSidebarEntry } from '#shared/bots/bot-sidebar-entries'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/bot-group'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotFromSidebar } from './BotRow'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

export function useBotSidebarNavigation(args: {
  enabled: boolean
  entries: readonly Entry[]
  activeWorkspaceId: string | null
  activeHostId: string | null
  onOpenBot: () => void
}): void {
  const readLatest = useLatestHandler(() => args)
  const keybindings = useAppStore((s) => s.keybindings)
  const activeModal = useAppStore((s) => s.activeModal)
  useEffect(() => {
    const platform = getShortcutPlatform()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        !readLatest().enabled ||
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        activeModal !== 'none' ||
        listHiddenByRailPage() ||
        // Why: while Bots search replaces the list with results, the saved row order is not what the user sees.
        document.querySelector('[data-bot-sidebar-list-under-results]') !== null ||
        (event.target instanceof Element &&
          event.target.closest('[data-shortcut-recorder-active]') !== null)
      ) {
        return
      }
      const actionId: KeybindingActionId | null = keybindingMatchesAction(
        'bot.navigateUp',
        event,
        platform,
        keybindings
      )
        ? 'bot.navigateUp'
        : keybindingMatchesAction('bot.navigateDown', event, platform, keybindings)
          ? 'bot.navigateDown'
          : null
      if (actionId === null || textFieldClaimsActionKey(event, actionId) || hasVisibleOverlay()) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) {
        return
      }
      const { entries, activeWorkspaceId, activeHostId, onOpenBot } = readLatest()
      const navEntries: BotNavigationEntry[] = entries.map((entry) => ({
        kind: entry.kind,
        homeId: folderWorkspaceKey(entry.home.id),
        hostId: entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
      }))
      const index = resolveSteppedBotIndex(
        navEntries,
        activeWorkspaceId === null ? null : { homeId: activeWorkspaceId, hostId: activeHostId },
        actionId === 'bot.navigateDown' ? 'down' : 'up'
      )
      const entry = index === -1 ? undefined : entries[index]
      if (entry?.kind === 'bot') {
        openBotFromSidebar(entry.bot, onOpenBot)
      }
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [activeModal, keybindings, readLatest])
}
