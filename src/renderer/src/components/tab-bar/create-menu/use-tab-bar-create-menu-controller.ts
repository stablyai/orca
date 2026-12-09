import { useCallback, useMemo, useState } from 'react'
import { useAgentLaunchPickerInventorySource } from '../../agent/use-agent-launch-picker-inventory'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { useTabAgentMenuLaunch } from '../../agent/launch-menu/use-tab-agent-menu-launch'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { useNewTabAgentMenuRows } from '../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type { TabAgentLaunchOption } from '../create-entry/tab-agent-launch-options'
import { buildTabCreateMenuOptions, type TabCreateMenuOption } from './tab-create-menu-options'
import { resolveWindowsShellLaunchTarget } from './windows-shell-launch'
import {
  buildWindowsShellMenuEntries,
  windowsShellMenuEntriesFor
} from './tab-bar-windows-shell-options'
import type { BuiltInWindowsTerminalShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import type {
  getProjectRuntimeShellMenuMode,
  resolveWindowsPowerShellImplementationSetting
} from '../model/use-tab-bar-runtime-model'
import type { TabBarCreateMenuController } from './tab-bar-create-menu-contract'
import type { TabCreateMenuGitGraphState } from './tab-create-menu-git-graph'
import type { TabBarCreateMenuShell } from './use-tab-bar-create-menu-shell'
import { usePluginNewFileMenuOptions } from './use-plugin-new-file-menu-options'

export function useTabBarCreateMenuController({
  worktreeId,
  resolvedGroupId,
  newTabMenuOpen,
  terminalOnly,
  gitGraph,
  showAgentLaunchItems = true,
  mobileEmulatorEnabled,
  managedBrowserCreationEnabled,
  mobileEmulatorCreationEnabled,
  workspaceHasSimulatorTab,
  showWindowsShellMenu,
  projectRuntimeShellMenuMode,
  defaultWindowsShell,
  defaultWindowsPowerShellImplementation,
  windowsTerminalCapabilities,
  hostShells,
  onNewTerminalTab,
  onNewTerminalWithShell,
  onNewBrowserTab,
  onNewSimulatorTab,
  onNewFileTab,
  onOpenFileTab,
  onOpenGitGraph,
  queueNewActiveTerminalFocusAfterNewTabMenuClose,
  queueTerminalTabFocusAfterNewTabMenuClose,
  queueFocusAfterNewTabMenuClose
}: {
  worktreeId: string
  resolvedGroupId: string
  newTabMenuOpen: boolean
  terminalOnly: boolean
  gitGraph?: TabCreateMenuGitGraphState
  showAgentLaunchItems?: boolean
  mobileEmulatorEnabled: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
  workspaceHasSimulatorTab: boolean
  showWindowsShellMenu: boolean
  projectRuntimeShellMenuMode: ReturnType<typeof getProjectRuntimeShellMenuMode>
  defaultWindowsShell: string
  defaultWindowsPowerShellImplementation: ReturnType<
    typeof resolveWindowsPowerShellImplementationSetting
  >
  windowsTerminalCapabilities: WindowsTerminalCapabilities
  /** The shells the host itself says it starts here, in place of this computer's probe of it. */
  hostShells?: readonly BuiltInWindowsTerminalShell[]
  onNewTerminalTab: () => void
  onNewTerminalWithShell?: (shell: string) => void
  onNewBrowserTab: () => void
  onNewSimulatorTab?: () => void
  onNewFileTab?: () => void
  onOpenFileTab?: () => void
  onOpenGitGraph?: () => void
} & Pick<
  TabBarCreateMenuShell,
  | 'queueNewActiveTerminalFocusAfterNewTabMenuClose'
  | 'queueTerminalTabFocusAfterNewTabMenuClose'
  | 'queueFocusAfterNewTabMenuClose'
>): TabBarCreateMenuController {
  // Only whether the search holds a query: the search keeps its own text, so a keystroke that
  // leaves this unchanged doesn't re-render the menu body and rebuild its agent menu.
  const [createMenuHasQuery, setCreateMenuHasQuery] = useState(false)
  const setCreateMenuQuery = useCallback(
    (query: string) => setCreateMenuHasQuery(query.trim().length > 0),
    []
  )
  const [prevNewTabMenuOpen, setPrevNewTabMenuOpen] = useState(newTabMenuOpen)
  if (prevNewTabMenuOpen !== newTabMenuOpen) {
    setPrevNewTabMenuOpen(newTabMenuOpen)
    if (!newTabMenuOpen) {
      setCreateMenuHasQuery(false)
    }
  }
  const agentDetectionTarget = useAgentDetectionTargetForWorktree(worktreeId)
  const agentMenu = useNewTabAgentMenuRows(
    worktreeId,
    newTabMenuOpen && showAgentLaunchItems,
    agentDetectionTarget,
    { wakeOnOpen: true, observationGroup: { worktreeId, groupId: resolvedGroupId } }
  )
  const [selectedPickerAgent, selectPickerAgent] = useState<AgentPickerEntry['agent']>()
  // Why: subscribed inside the open menu only; catalog reads landing here would re-render the tab bar.
  const agentPickerInventory = useAgentLaunchPickerInventorySource(
    worktreeId,
    agentMenu,
    newTabMenuOpen && showAgentLaunchItems,
    selectedPickerAgent
  )
  const windowsShellEntries = useMemo(() => {
    if (hostShells) {
      return onNewTerminalWithShell ? windowsShellMenuEntriesFor(hostShells) : undefined
    }
    return buildWindowsShellMenuEntries({
      showWindowsShellMenu,
      hasShellLauncher: Boolean(onNewTerminalWithShell),
      projectRuntimeShellMenuMode,
      defaultWindowsShell,
      gitBashAvailable: windowsTerminalCapabilities.gitBashAvailable,
      wslAvailable: windowsTerminalCapabilities.wslAvailable
    })
  }, [
    defaultWindowsShell,
    hostShells,
    onNewTerminalWithShell,
    projectRuntimeShellMenuMode,
    showWindowsShellMenu,
    windowsTerminalCapabilities.gitBashAvailable,
    windowsTerminalCapabilities.wslAvailable
  ])
  const baseCreateMenuOptions = useMemo(
    () =>
      buildTabCreateMenuOptions({
        terminalOnly,
        windowsShellEntries,
        hasGitGraph: !terminalOnly && Boolean(gitGraph?.visible && onOpenGitGraph),
        gitGraphDisabled: gitGraph?.disabled,
        gitGraphDisabledReason: gitGraph?.disabledTooltip,
        hasNewBrowser: !terminalOnly && managedBrowserCreationEnabled,
        hasNewMarkdown: !terminalOnly && Boolean(onNewFileTab),
        hasOpenMarkdown: !terminalOnly && Boolean(onOpenFileTab),
        hasSimulator:
          !terminalOnly &&
          mobileEmulatorEnabled &&
          mobileEmulatorCreationEnabled &&
          Boolean(onNewSimulatorTab),
        simulatorIsGoTo: workspaceHasSimulatorTab
      }),
    [
      gitGraph?.disabled,
      gitGraph?.disabledTooltip,
      gitGraph?.visible,
      mobileEmulatorEnabled,
      managedBrowserCreationEnabled,
      mobileEmulatorCreationEnabled,
      onNewFileTab,
      onNewSimulatorTab,
      onOpenFileTab,
      onOpenGitGraph,
      terminalOnly,
      windowsShellEntries,
      workspaceHasSimulatorTab
    ]
  )
  // Why: menu models shell categories not executables; preserve the user's chosen PowerShell 7+ over
  // inbox powershell.exe. The host's own shells go as categories: it applies its owner's choice at spawn.
  const shellLaunchTarget = (shell: BuiltInWindowsTerminalShell): string =>
    hostShells
      ? shell
      : resolveWindowsShellLaunchTarget(
          shell,
          defaultWindowsPowerShellImplementation,
          windowsTerminalCapabilities.pwshAvailable
        )
  const handleBaseSelectCreateMenuOption = (option: TabCreateMenuOption): void => {
    switch (option.kind) {
      case 'new-terminal':
        queueNewActiveTerminalFocusAfterNewTabMenuClose()
        onNewTerminalTab()
        break
      case 'new-terminal-shell':
        if (!onNewTerminalWithShell || !option.shell) {
          break
        }
        queueNewActiveTerminalFocusAfterNewTabMenuClose()
        onNewTerminalWithShell(shellLaunchTarget(option.shell))
        break
      case 'new-browser':
        onNewBrowserTab()
        break
      case 'new-markdown':
        onNewFileTab?.()
        break
      case 'open-markdown':
        onOpenFileTab?.()
        break
      case 'git-graph':
        if (!option.disabled) {
          onOpenGitGraph?.()
        }
        break
      case 'new-simulator':
      case 'go-to-simulator':
        onNewSimulatorTab?.()
        break
      case 'new-plugin-file': // usePluginNewFileMenuOptions handles these first.
    }
  }
  const pluginCreateMenu = usePluginNewFileMenuOptions(
    baseCreateMenuOptions,
    handleBaseSelectCreateMenuOption,
    resolvedGroupId
  )
  const launchAgentRow = useTabAgentMenuLaunch({
    worktreeId,
    groupId: resolvedGroupId,
    launchSource: 'tab_bar_quick_launch',
    onFocusTerminal: queueTerminalTabFocusAfterNewTabMenuClose,
    onFocusHostTerminal: queueNewActiveTerminalFocusAfterNewTabMenuClose,
    onFocusChat: (tabId) =>
      queueFocusAfterNewTabMenuClose(() => requestNativeChatComposerFocus(tabId), true)
  })
  const launchAgentFromNewTabEntry = (option: TabAgentLaunchOption) => {
    if (option.row) {
      return option.setup
        ? launchAgentRow(option.row, option.setup, option.pickerEntry)
        : launchAgentRow(option.row)
    }
    return false
  }

  return {
    agentMenu,
    agentPickerInventory,
    selectPickerAgent,
    launchAgentRow,
    setCreateMenuQuery,
    createMenuOptions: pluginCreateMenu.menuOptions,
    windowsShellEntries,
    shellLaunchTarget,
    handleSelectCreateMenuOption: pluginCreateMenu.onSelectMenuOption,
    launchAgentFromNewTabEntry,
    showStaticCreateMenuItems: !createMenuHasQuery
  }
}
