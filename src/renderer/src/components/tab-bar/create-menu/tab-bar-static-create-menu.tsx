import React from 'react'
import { FilePlus, FileText, GitGraph, Globe, Smartphone, TerminalSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { MobileEmulatorTabIntroCallout } from '../../emulator-pane/tab-intro/MobileEmulatorTabIntroCallout'
import { NewTabMenuTipSlot } from '../menu-fit/NewTabMenuTipSlot'
import { ShellIcon } from '../../terminal/shells/ShellIcon'
import { useAppStore } from '@/store/index'
import { usePluginNewFiles } from '@/store/plugins/file-creation/plugin-new-files'
import { PluginContributionIcon } from '../../plugins/PluginContributionIcon'
import type { WindowsShellMenuEntry } from './tab-bar-windows-shell-options'
import { isMacOs } from '../model/use-tab-bar-runtime-model'
import type { TabBarCreateMenuController } from './tab-bar-create-menu-contract'
import type { TabBarProps } from '../tab-bar-props'
import { TabBarCreateRow } from './TabBarCreateRow'
import {
  NEW_TAB_MENU_LAYOUT_SETTING,
  type NewTabMenuSurface
} from '../../../../../shared/new-tab-menu/new-tab-menu-layout'
import {
  CREATE_ROW_GIT_GRAPH_ID,
  CREATE_ROW_MOBILE_EMULATOR_ID,
  CREATE_ROW_TERMINAL_ID,
  type TabBarCreateRowItem
} from './tab-bar-create-row-item'
import type { TabCreateMenuGitGraphState } from './tab-create-menu-git-graph'

const ICON_CLASS = 'size-4'

export type TabBarStaticCreateMenuActions = Pick<
  TabBarProps,
  | 'onNewTerminalTab'
  | 'onNewTerminalWithShell'
  | 'onNewBrowserTab'
  | 'onNewSimulatorTab'
  | 'onNewFileTab'
  | 'onOpenFileTab'
> & {
  /** Which + menu this is; the floating panel leads with Markdown and keeps its own layout. */
  newTabMenuSurface?: NewTabMenuSurface
  onOpenGitGraph?: () => void
}

export function TabBarStaticCreateMenu({
  groupId,
  terminalOnly,
  gitGraph,
  mobileEmulatorEnabled,
  managedBrowserCreationEnabled,
  mobileEmulatorCreationEnabled,
  workspaceHasSimulatorTab,
  showMobileEmulatorIntroCallout,
  props,
  windowsShellEntries,
  shellLaunchTarget,
  queueNewActiveTerminalFocusAfterNewTabMenuClose
}: {
  props: TabBarStaticCreateMenuActions
  groupId: string
  terminalOnly: boolean
  gitGraph?: TabCreateMenuGitGraphState
  mobileEmulatorEnabled: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
  workspaceHasSimulatorTab: boolean
  showMobileEmulatorIntroCallout: boolean
  windowsShellEntries: WindowsShellMenuEntry[] | undefined
  shellLaunchTarget: TabBarCreateMenuController['shellLaunchTarget']
  queueNewActiveTerminalFocusAfterNewTabMenuClose: () => void
}): React.ReactNode {
  const t = useTranslate()
  const {
    newTabMenuSurface = 'tab-bar',
    onNewTerminalTab,
    onNewTerminalWithShell,
    onNewBrowserTab,
    onNewSimulatorTab,
    onNewFileTab,
    onOpenFileTab,
    onOpenGitGraph
  } = props
  const pluginNewFiles = usePluginNewFiles()
  // A teammate's emulator streams the host's simulator to their own tab, as a paired desktop's does.
  const emulatorOffered = !terminalOnly && mobileEmulatorCreationEnabled
  const simulatorAvailable = emulatorOffered && mobileEmulatorEnabled

  const terminalItems: TabBarCreateRowItem[] =
    windowsShellEntries && onNewTerminalWithShell
      ? windowsShellEntries.map((entry, index) => ({
          // Why: the first entry is the default shell, which New Terminal's shortcut opens.
          id: index === 0 ? CREATE_ROW_TERMINAL_ID : `${CREATE_ROW_TERMINAL_ID}:${entry.shell}`,
          locked: index === 0,
          label: `${t('auto.components.tab.bar.TabBar.7c1313d237', 'New Terminal:')} ${entry.label}`,
          icon: <ShellIcon shell={entry.shell} size={16} />,
          actionId: index === 0 ? 'tab.newTerminal' : undefined,
          run: () => {
            queueNewActiveTerminalFocusAfterNewTabMenuClose()
            onNewTerminalWithShell(shellLaunchTarget(entry.shell))
          }
        }))
      : [
          {
            id: CREATE_ROW_TERMINAL_ID,
            locked: true,
            label: t('auto.components.tab.bar.TabBar.d364f3c8d4', 'New Terminal'),
            icon: <TerminalSquare className={ICON_CLASS} />,
            actionId: 'tab.newTerminal',
            run: () => {
              queueNewActiveTerminalFocusAfterNewTabMenuClose()
              onNewTerminalTab()
            }
          }
        ]
  const browserItems: TabBarCreateRowItem[] =
    !terminalOnly && managedBrowserCreationEnabled
      ? [
          {
            id: 'browser',
            label: t('auto.components.tab.bar.TabBar.4833fb2cbe', 'New Browser Tab'),
            icon: <Globe className={ICON_CLASS} />,
            actionId: 'tab.newBrowser',
            run: onNewBrowserTab
          }
        ]
      : []
  const markdownItems: TabBarCreateRowItem[] =
    !terminalOnly && onNewFileTab
      ? [
          {
            id: 'markdown',
            label: t('auto.components.tab.bar.TabBar.3d5d6c960d', 'New Markdown'),
            icon: <FilePlus className={ICON_CLASS} />,
            actionId: 'tab.newMarkdown',
            run: onNewFileTab
          },
          // Plugin file types create files the same way, so they travel with New Markdown.
          ...pluginNewFiles.map((newFile): TabBarCreateRowItem => ({
            id: `plugin-file:${newFile.key}`,
            label: newFile.title,
            detail: newFile.pluginName,
            icon: (
              <PluginContributionIcon
                url={newFile.iconUrl}
                fallback={FilePlus}
                className={ICON_CLASS}
              />
            ),
            run: () => {
              void useAppStore.getState().openNewPluginFileInActiveWorkspace(newFile, groupId)
            }
          }))
        ]
      : []
  const openMarkdownItems: TabBarCreateRowItem[] =
    !terminalOnly && onOpenFileTab
      ? [
          {
            id: 'open-markdown',
            label: t('auto.components.tab.bar.TabBar.4f327c8b3d', 'Open Markdown...'),
            icon: <FileText className={ICON_CLASS} />,
            actionId: 'tab.openMarkdown',
            run: onOpenFileTab
          }
        ]
      : []
  const gitGraphItems: TabBarCreateRowItem[] =
    !terminalOnly && newTabMenuSurface !== 'floating-panel' && gitGraph?.visible && onOpenGitGraph
      ? [
          {
            id: CREATE_ROW_GIT_GRAPH_ID,
            label: t('gitGraph.title', 'Git Graph'),
            icon: <GitGraph className={ICON_CLASS} />,
            actionId: 'tab.openGitGraph',
            disabled: gitGraph.disabled,
            disabledTooltip: gitGraph.disabledTooltip,
            run: onOpenGitGraph
          }
        ]
      : []
  const simulatorItems: TabBarCreateRowItem[] =
    onNewSimulatorTab && simulatorAvailable
      ? [
          {
            id: CREATE_ROW_MOBILE_EMULATOR_ID,
            label: workspaceHasSimulatorTab
              ? t('auto.components.tab.bar.TabBar.b426bb2615', 'Go to Mobile Emulator')
              : t('auto.components.tab.bar.TabBar.fd2b42aaa3', 'New Mobile Emulator'),
            icon: <Smartphone className={ICON_CLASS} />,
            actionId: 'tab.newSimulator',
            run: onNewSimulatorTab
          }
        ]
      : // Only surfaces that can host an emulator offer turning it back on.
        newTabMenuSurface === 'tab-bar' && emulatorOffered && !mobileEmulatorEnabled
        ? [
            {
              // Why: the customizer is where people look for a missing icon, so it can turn the feature back on.
              id: CREATE_ROW_MOBILE_EMULATOR_ID,
              label: t('auto.components.tab.bar.TabBar.fd2b42aaa3', 'New Mobile Emulator'),
              icon: <Smartphone className={ICON_CLASS} />,
              actionId: 'tab.newSimulator',
              run: () => {},
              enable: () => useAppStore.getState().updateSettings({ mobileEmulatorEnabled: true })
            }
          ]
        : []
  const items =
    newTabMenuSurface === 'floating-panel'
      ? [
          ...markdownItems,
          ...openMarkdownItems,
          ...terminalItems,
          ...browserItems,
          ...simulatorItems
        ]
      : [
          ...terminalItems,
          ...browserItems,
          ...markdownItems,
          ...openMarkdownItems,
          ...gitGraphItems,
          ...simulatorItems
        ]

  return (
    <TabBarCreateRow
      items={items}
      customizable={!terminalOnly}
      layoutSetting={NEW_TAB_MENU_LAYOUT_SETTING[newTabMenuSurface]}
      renderBelow={(shownIds, anchor) => (
        <NewTabMenuTipSlot
          eligible={
            showMobileEmulatorIntroCallout && isMacOs && shownIds.has(CREATE_ROW_MOBILE_EMULATOR_ID)
          }
        >
          <MobileEmulatorTabIntroCallout anchor={anchor} />
        </NewTabMenuTipSlot>
      )}
    />
  )
}
