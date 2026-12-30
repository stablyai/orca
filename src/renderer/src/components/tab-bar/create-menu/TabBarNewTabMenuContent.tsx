import React from 'react'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ProjectedAgentMenuItems } from '../../agent/launch-menu/AgentMenuItems'
import { OpenAgentSettingsMenuItem } from '../../agent/launch-menu/OpenAgentSettingsMenuItem'
import { TabBarAgentPickerEntry } from '../create-entry/TabBarAgentPickerEntry'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { TabBarCreateMenuShell } from './use-tab-bar-create-menu-shell'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import {
  TabBarStaticCreateMenu,
  type TabBarStaticCreateMenuActions
} from './tab-bar-static-create-menu'
import { EMPTY_MENU_OPTIONS } from '../create-entry/tab-create-entry-empty-options'
import { NewTabMenuContent } from '../menu-fit/NewTabMenuContent'
import {
  botHomeOffers,
  type BotNewChatAgent
} from '../../../../../shared/bots/settings/bot-agent-choices'
import type { BuiltInWindowsTerminalShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { BotNewChatMenuItems } from '../../bots/chats/BotNewChatMenuItems'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { BotGroupNewThreadMenuItems } from '../../bots/groups/BotGroupNewThreadMenuItems'
import { advanceAgentSessionsTourPastNewTab } from '@/components/contextual-tours/agent-sessions-tour-new-tab'
import { floatingTerminalCreateActions } from '@/components/floating-terminal/workspace/use-floating-terminal-create-actions'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  useCustomTerminalAgentMenuOptions,
  type CustomTerminalAgentMenuOption
} from '@/lib/agent-session/launch/custom-terminal/custom-terminal-agent-menu'
import { launchCustomTerminalAgentInTab } from '@/lib/agent-session/launch/custom-terminal/launch-custom-terminal-agent'

export type TabBarNewTabMenuContentProps = {
  props: TabBarProps
  runtime: TabBarRuntimeModel
  createMenu: TabBarCreateMenuShell
  activeUnifiedTabId: string | null
  activeClientHostedBrowserRowId: string | null
  bot: Bot | null
  /** A teammate's: what the owner's computer offers, read while the menu is open. */
  sharedBot: {
    ownerAgents: readonly BotNewChatAgent[] | null
    hostShells: readonly BuiltInWindowsTerminalShell[] | null
  } | null
  botGroup: BotGroup | null
}

type TabBarNewTabMenuBodyProps = {
  worktreeId: string
  resolvedGroupId: string
  terminalOnly: boolean
  showAgentLaunchItems: boolean
  excludedTabId: string | null
  newTabMenuOpen: boolean
  setNewTabMenuOpen: (open: boolean) => void
  queueNewActiveTerminalFocusAfterNewTabMenuClose: () => void
  queueTerminalTabFocusAfterNewTabMenuClose: (tabId: string) => void
  queueFocusAfterNewTabMenuClose: (focus: () => void, synchronous?: true) => void
  mobileEmulatorEnabled: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
  workspaceHasSimulatorTab: boolean
  showMobileEmulatorIntroCallout: boolean
  showWindowsShellMenu: boolean
  projectRuntimeShellMenuMode: TabBarRuntimeModel['projectRuntimeShellMenuMode']
  defaultWindowsShell: string
  defaultWindowsPowerShellImplementation: TabBarRuntimeModel['defaultWindowsPowerShellImplementation']
  windowsTerminalCapabilities: TabBarRuntimeModel['windowsTerminalCapabilities']
  newTabMenuSurface: TabBarStaticCreateMenuActions['newTabMenuSurface']
  onNewTerminalTab: TabBarStaticCreateMenuActions['onNewTerminalTab']
  onNewTerminalWithShell: TabBarStaticCreateMenuActions['onNewTerminalWithShell']
  onNewBrowserTab: TabBarStaticCreateMenuActions['onNewBrowserTab']
  onNewSimulatorTab: TabBarStaticCreateMenuActions['onNewSimulatorTab']
  onNewFileTab: TabBarStaticCreateMenuActions['onNewFileTab']
  onOpenFileTab: TabBarStaticCreateMenuActions['onOpenFileTab']
  onOpenEntry: TabBarProps['onOpenEntry']
  bot: Bot | null
  sharedBot: TabBarNewTabMenuContentProps['sharedBot']
  botGroup: BotGroup | null
}

const NO_HOST_SHELLS: readonly BuiltInWindowsTerminalShell[] = []

// Mounted inside DropdownMenuContent so picker/row hooks run only while the menu is open.
const TabBarNewTabMenuBody = React.memo(function TabBarNewTabMenuBody({
  worktreeId,
  resolvedGroupId,
  terminalOnly,
  showAgentLaunchItems,
  excludedTabId,
  newTabMenuOpen,
  setNewTabMenuOpen,
  queueNewActiveTerminalFocusAfterNewTabMenuClose,
  queueTerminalTabFocusAfterNewTabMenuClose,
  queueFocusAfterNewTabMenuClose,
  mobileEmulatorEnabled,
  managedBrowserCreationEnabled,
  mobileEmulatorCreationEnabled,
  workspaceHasSimulatorTab,
  showMobileEmulatorIntroCallout,
  showWindowsShellMenu,
  projectRuntimeShellMenuMode,
  defaultWindowsShell,
  defaultWindowsPowerShellImplementation,
  windowsTerminalCapabilities,
  newTabMenuSurface,
  onNewTerminalTab,
  onNewTerminalWithShell,
  onNewBrowserTab,
  onNewSimulatorTab,
  onNewFileTab,
  onOpenFileTab,
  onOpenEntry,
  bot,
  sharedBot,
  botGroup
}: TabBarNewTabMenuBodyProps): React.JSX.Element {
  const createMenu = useTabBarCreateMenuController({
    worktreeId,
    resolvedGroupId,
    newTabMenuOpen,
    terminalOnly,
    showAgentLaunchItems,
    includeChatOnlyInstalled: Boolean(bot && !sharedBot),
    mobileEmulatorEnabled,
    managedBrowserCreationEnabled,
    mobileEmulatorCreationEnabled,
    workspaceHasSimulatorTab,
    showWindowsShellMenu,
    projectRuntimeShellMenuMode,
    defaultWindowsShell,
    defaultWindowsPowerShellImplementation,
    windowsTerminalCapabilities,
    // A teammate's shells are the host's: it starts them, whatever this computer runs.
    hostShells: sharedBot ? (sharedBot.hostShells ?? NO_HOST_SHELLS) : undefined,
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewSimulatorTab,
    onNewFileTab,
    onOpenFileTab,
    queueNewActiveTerminalFocusAfterNewTabMenuClose,
    queueTerminalTabFocusAfterNewTabMenuClose,
    queueFocusAfterNewTabMenuClose
  })
  const {
    agentMenu,
    agentPickerInventory,
    selectPickerAgent,
    launchAgentRow,
    setCreateMenuQuery,
    createMenuOptions,
    windowsShellEntries,
    shellLaunchTarget,
    handleSelectCreateMenuOption,
    launchAgentFromNewTabEntry,
    showStaticCreateMenuItems
  } = createMenu
  const staticCreateMenuActions: TabBarStaticCreateMenuActions = {
    newTabMenuSurface,
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewSimulatorTab,
    onNewFileTab,
    onOpenFileTab
  }

  const botOffers = bot ? botHomeOffers(bot, agentMenu, sharedBot) : null
  const workspaceTabs = botOffers?.workspaceTabs ?? 'all'
  const customTerminalAgentOptions = useCustomTerminalAgentMenuOptions(
    worktreeId,
    newTabMenuOpen && showAgentLaunchItems && !botGroup
  )
  const launchCustomTerminalOption = (option: CustomTerminalAgentMenuOption): void => {
    void launchCustomTerminalAgentInTab({
      worktreeId,
      customAgentId: option.id,
      groupId: resolvedGroupId,
      presentation: 'focused'
    })
  }

  return (
    <>
      {!terminalOnly && onOpenEntry ? (
        <>
          <TabBarAgentPickerEntry
            inventory={agentPickerInventory}
            customAgentRows={
              agentMenu.state === 'settled'
                ? agentMenu.rows.filter((row) => 'custom' in row && row.custom === true)
                : undefined
            }
            terminalPending={agentMenu.state === 'settled' && agentMenu.terminalPending}
            worktreeId={worktreeId}
            groupId={resolvedGroupId}
            excludedTabId={excludedTabId}
            menuOpen={newTabMenuOpen}
            menuOptions={workspaceTabs === 'none' ? EMPTY_MENU_OPTIONS : createMenuOptions}
            // A group's home offers its agents only through its thread, below; a bot's
            // home searches its own chats in their place.
            hideAgents={botGroup !== null}
            botHome={
              bot && botOffers && !terminalOnly ? { bot, agents: botOffers.searchAgents } : null
            }
            onLaunchAgentOption={launchAgentFromNewTabEntry}
            customTerminalAgentOptions={bot ? undefined : customTerminalAgentOptions}
            onLaunchCustomTerminalAgent={launchCustomTerminalOption}
            onOpenDefaultTerminal={
              workspaceTabs === 'none'
                ? undefined
                : () => {
                    queueNewActiveTerminalFocusAfterNewTabMenuClose()
                    onNewTerminalTab()
                  }
            }
            onOpenEntry={onOpenEntry}
            onQueryChange={setCreateMenuQuery}
            onQueueSwitchFocus={queueFocusAfterNewTabMenuClose}
            onSelectMenuOption={handleSelectCreateMenuOption}
            onDidOpenEntry={() => setNewTabMenuOpen(false)}
          />
          {showStaticCreateMenuItems ? <DropdownMenuSeparator className="my-0 mb-1.5" /> : null}
        </>
      ) : null}
      {/* While a query is typed, the bot's chats are search results above instead. */}
      {bot && botOffers && !terminalOnly && showStaticCreateMenuItems ? (
        <>
          <BotNewChatMenuItems
            bot={bot}
            offers={botOffers}
            workspaceId={worktreeId}
            groupId={resolvedGroupId}
            model={agentMenu}
            runLaunch={launchAgentRow}
          />
          {workspaceTabs === 'none' ? null : <DropdownMenuSeparator />}
        </>
      ) : null}
      {botGroup && !terminalOnly ? (
        <>
          <BotGroupNewThreadMenuItems group={botGroup} />
          {showStaticCreateMenuItems ? <DropdownMenuSeparator /> : null}
        </>
      ) : null}
      {showStaticCreateMenuItems && workspaceTabs !== 'none' ? (
        <TabBarStaticCreateMenu
          props={staticCreateMenuActions}
          groupId={resolvedGroupId}
          terminalOnly={terminalOnly}
          mobileEmulatorEnabled={mobileEmulatorEnabled}
          managedBrowserCreationEnabled={managedBrowserCreationEnabled}
          mobileEmulatorCreationEnabled={mobileEmulatorCreationEnabled}
          workspaceHasSimulatorTab={workspaceHasSimulatorTab}
          showMobileEmulatorIntroCallout={showMobileEmulatorIntroCallout}
          windowsShellEntries={windowsShellEntries}
          shellLaunchTarget={shellLaunchTarget}
          queueNewActiveTerminalFocusAfterNewTabMenuClose={
            queueNewActiveTerminalFocusAfterNewTabMenuClose
          }
        />
      ) : null}
      {showStaticCreateMenuItems && showAgentLaunchItems && !botGroup && workspaceTabs === 'all' ? (
        <>
          <DropdownMenuSeparator />
          {bot ? (
            <OpenAgentSettingsMenuItem variant="create" />
          ) : (
            <ProjectedAgentMenuItems
              model={agentMenu}
              pickerInventory={agentPickerInventory}
              onSelectPickerAgent={selectPickerAgent}
              hidePickerSearch={!terminalOnly && Boolean(onOpenEntry)}
              runLaunch={launchAgentRow}
              worktreeId={worktreeId}
              groupId={resolvedGroupId}
              customTerminalAgents={bot ? [] : customTerminalAgentOptions}
            />
          )}
        </>
      ) : null}
    </>
  )
})

export function TabBarNewTabMenuContent({
  props,
  runtime,
  createMenu,
  activeUnifiedTabId,
  activeClientHostedBrowserRowId,
  bot,
  sharedBot,
  botGroup
}: TabBarNewTabMenuContentProps): React.JSX.Element {
  // The floating panel's menu leads with Markdown, opens local documents and has no agent picker.
  const floatingPanel = isFloatingWorkspaceId(props.worktreeId)
  const dismissedByEscapeRef = React.useRef(false)
  const menuOpen = createMenu.newTabMenuOpen
  React.useEffect(() => {
    if (!menuOpen) {
      return
    }
    // Window capture runs before the Radix layers whose Escape closes the menu ahead of React handlers.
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
      align="start"
      sideOffset={6}
      className="w-72 max-w-[calc(100vw-1rem)] rounded-[11px] border-border/80 p-1 shadow-[0_16px_36px_rgba(0,0,0,0.24)]"
      onCloseAutoFocus={(event) => {
        // Why: Radix restores focus to the "+" trigger on close, stealing it from the freshly-mounted terminal; Escape mounts nothing.
        if (!dismissedByEscapeRef.current) {
          event.preventDefault()
        }
        dismissedByEscapeRef.current = false
        createMenu.runPendingNewTabMenuFocusAfterClose()
        advanceAgentSessionsTourPastNewTab()
      }}
    >
      <TabBarNewTabMenuBody
        worktreeId={props.worktreeId}
        resolvedGroupId={runtime.resolvedGroupId}
        terminalOnly={props.terminalOnly ?? false}
        showAgentLaunchItems={props.showAgentLaunchItems ?? true}
        excludedTabId={activeClientHostedBrowserRowId === null ? activeUnifiedTabId : null}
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
        newTabMenuSurface={floatingPanel ? 'floating-panel' : 'tab-bar'}
        onNewTerminalTab={props.onNewTerminalTab}
        onNewTerminalWithShell={props.onNewTerminalWithShell}
        onNewBrowserTab={props.onNewBrowserTab}
        onNewSimulatorTab={props.onNewSimulatorTab}
        onNewFileTab={props.onNewFileTab}
        onOpenFileTab={
          floatingPanel
            ? () => floatingTerminalCreateActions.openFloatingMarkdownTab(runtime.resolvedGroupId)
            : props.onOpenFileTab
        }
        onOpenEntry={floatingPanel ? undefined : props.onOpenEntry}
        bot={bot}
        sharedBot={sharedBot}
        botGroup={botGroup}
      />
    </NewTabMenuContent>
  )
}
