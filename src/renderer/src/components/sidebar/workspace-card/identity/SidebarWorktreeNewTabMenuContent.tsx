import React, { useCallback, useEffect, useRef } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { NewTabMenuContent } from '@/components/tab-bar/menu-fit/NewTabMenuContent'
import { TabBarNewTabMenuBody } from '@/components/tab-bar/create-menu/TabBarNewTabMenuContent'
import type { TabBarCreateMenuShell } from '@/components/tab-bar/create-menu/use-tab-bar-create-menu-shell'
import { useTabBarRuntimeModel } from '@/components/tab-bar/model/use-tab-bar-runtime-model'
import { useTabGroupCreationCommands } from '@/components/tab-group/workspace-model/useTabGroupCreationCommands'
import {
  findBotByWorkspace,
  useBotGroupForWorkspace,
  useWorkspaceAgents
} from '@/components/bots/workspaces/bot-workspace'
import {
  useSharedBotHostShells,
  useSharedBotOwnerAgents
} from '@/components/bots/sharing/use-shared-bot-menu-reads'
import {
  sharedBotHostOf,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { advanceAgentSessionsTourPastNewTab } from '@/components/contextual-tours/agent-sessions-tour-new-tab'
import type { TabCreateEntryArgs } from '@/components/tab-bar/create-entry/tab-create-entry-action'
import { resolveSidebarNewTabGroupId } from './sidebar-workspace-new-tab-activation'

export type SidebarWorktreeNewTabMenuContentProps = {
  worktreeId: string
  isActive: boolean
  createMenu: TabBarCreateMenuShell
  onBeforeCreateTab: () => boolean
}

// Mounted only while Radix DropdownMenuContent is open, keeping idle sidebar cards subscription-free.
function SidebarWorktreeNewTabMenuBodyHost({
  worktreeId,
  isActive,
  createMenu,
  onBeforeCreateTab
}: SidebarWorktreeNewTabMenuContentProps): React.JSX.Element {
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', worktreeId)
  const firstGroupId = useAppStoreEntry('groupsByWorktree', worktreeId, (groups) => groups?.[0]?.id)
  const targetGroupId = resolveSidebarNewTabGroupId(activeGroupId, firstGroupId, worktreeId)
  const activeUnifiedTabId = useAppStoreEntry(
    'groupsByWorktree',
    isActive ? worktreeId : null,
    (groups) => {
      const group = groups?.find((candidate) => candidate.id === targetGroupId)
      return group?.activeTabId ?? null
    }
  )
  const runtime = useTabBarRuntimeModel({ worktreeId, groupId: targetGroupId })
  const commands = useTabGroupCreationCommands({
    groupId: runtime.resolvedGroupId,
    worktreeId,
    worktreeState: { mobileEmulatorEnabled: runtime.mobileEmulatorEnabled }
  })
  const botGroup = useBotGroupForWorkspace(worktreeId)
  useSharedBotHosts()
  const bots = useWorkspaceAgents(worktreeId)
  const bot = findBotByWorkspace(bots, worktreeId)
  const sharedBot = bot !== null && sharedBotHostOf(bot.hostId) !== null
  const ownerAgents = useSharedBotOwnerAgents(bot, sharedBot, createMenu.newTabMenuOpen)
  const hostShells = useSharedBotHostShells(bot, sharedBot, createMenu.newTabMenuOpen, worktreeId)

  const handleNewTerminalTab = useCallback(() => {
    if (!onBeforeCreateTab()) {
      return
    }
    commands.newTerminalTab()
  }, [commands, onBeforeCreateTab])

  const handleNewTerminalWithShell = useCallback(
    (shell: string) => {
      if (!onBeforeCreateTab()) {
        return
      }
      commands.newTerminalWithShell(shell)
    },
    [commands, onBeforeCreateTab]
  )

  const handleNewBrowserTab = useCallback(() => {
    if (!onBeforeCreateTab()) {
      return
    }
    commands.newBrowserTab()
  }, [commands, onBeforeCreateTab])

  const handleNewSimulatorTab = commands.newSimulatorTab
    ? () => {
        if (!onBeforeCreateTab()) {
          return
        }
        commands.newSimulatorTab?.()
      }
    : undefined

  const handleNewFileTab = useCallback(() => {
    if (!onBeforeCreateTab()) {
      return
    }
    void commands.newFileTab()
  }, [commands, onBeforeCreateTab])

  const handleOpenEntry = useCallback(
    async (args: TabCreateEntryArgs) => {
      if (!onBeforeCreateTab()) {
        return
      }
      await commands.openEntry(args)
    },
    [commands, onBeforeCreateTab]
  )

  return (
    <TabBarNewTabMenuBody
      worktreeId={worktreeId}
      resolvedGroupId={runtime.resolvedGroupId}
      terminalOnly={false}
      showAgentLaunchItems
      excludedTabId={isActive ? (activeUnifiedTabId ?? null) : null}
      newTabMenuOpen={createMenu.newTabMenuOpen}
      setNewTabMenuOpen={createMenu.setNewTabMenuOpen}
      queueNewActiveTerminalFocusAfterNewTabMenuClose={
        createMenu.queueNewActiveTerminalFocusAfterNewTabMenuClose
      }
      queueTerminalTabFocusAfterNewTabMenuClose={
        createMenu.queueTerminalTabFocusAfterNewTabMenuClose
      }
      queueFocusAfterNewTabMenuClose={createMenu.queueFocusAfterNewTabMenuClose}
      mobileEmulatorEnabled={runtime.mobileEmulatorEnabled}
      managedBrowserCreationEnabled={runtime.managedBrowserCreationEnabled}
      mobileEmulatorCreationEnabled={runtime.mobileEmulatorCreationEnabled}
      workspaceHasSimulatorTab={runtime.workspaceHasSimulatorTab}
      showMobileEmulatorIntroCallout={runtime.showMobileEmulatorIntroCallout}
      showWindowsShellMenu={runtime.showWindowsShellMenu}
      projectRuntimeShellMenuMode={runtime.projectRuntimeShellMenuMode}
      defaultWindowsShell={runtime.defaultWindowsShell}
      defaultWindowsPowerShellImplementation={runtime.defaultWindowsPowerShellImplementation}
      windowsTerminalCapabilities={runtime.windowsTerminalCapabilities}
      newTabMenuSurface="tab-bar"
      onBeforeCreateTab={onBeforeCreateTab}
      onNewTerminalTab={handleNewTerminalTab}
      onNewTerminalWithShell={handleNewTerminalWithShell}
      onNewBrowserTab={handleNewBrowserTab}
      onNewSimulatorTab={handleNewSimulatorTab}
      onNewFileTab={handleNewFileTab}
      onOpenFileTab={undefined}
      onOpenEntry={handleOpenEntry}
      bot={bot}
      sharedBot={sharedBot ? { ownerAgents, hostShells } : null}
      botGroup={botGroup}
    />
  )
}

export function SidebarWorktreeNewTabMenuContent({
  worktreeId,
  isActive,
  createMenu,
  onBeforeCreateTab
}: SidebarWorktreeNewTabMenuContentProps): React.JSX.Element {
  const dismissedByEscapeRef = useRef(false)
  const menuOpen = createMenu.newTabMenuOpen
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    // Window capture runs before Radix layers whose Escape closes the menu ahead of React handlers.
    const trackKey = (event: KeyboardEvent): void => {
      dismissedByEscapeRef.current = event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)
    }
    const clear = (): void => {
      dismissedByEscapeRef.current = false
    }
    window.addEventListener('keydown', trackKey, true)
    window.addEventListener('pointerdown', clear, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', trackKey, true)
      window.removeEventListener('pointerdown', clear, true)
      window.removeEventListener('blur', clear)
    }
  }, [menuOpen])

  return (
    <NewTabMenuContent
      side="right"
      align="start"
      sideOffset={8}
      className="w-72 max-w-[calc(100vw-1rem)]"
      onClick={(event) => event.stopPropagation()}
      onCloseAutoFocus={(event) => {
        // Why: Radix would restore focus to the card's "+" and steal it from the new tab; Escape mounts nothing.
        if (!dismissedByEscapeRef.current) {
          event.preventDefault()
        }
        dismissedByEscapeRef.current = false
        createMenu.runPendingNewTabMenuFocusAfterClose()
        advanceAgentSessionsTourPastNewTab()
      }}
    >
      <SidebarWorktreeNewTabMenuBodyHost
        worktreeId={worktreeId}
        isActive={isActive}
        createMenu={createMenu}
        onBeforeCreateTab={onBeforeCreateTab}
      />
    </NewTabMenuContent>
  )
}
