// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Bot } from '../../../../../shared/bot-types'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { TabBarItemProjection } from '../model/use-tab-bar-item-projection'

const launch = vi.hoisted(() => ({ startSideChat: vi.fn(), newHomeChat: vi.fn() }))

// The + menu's real content and controller; only the rows around the bot's chats are stubbed.
vi.mock('../../agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventorySource: () => ({})
}))
vi.mock('../../agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useNewTabAgentMenuRows: () => ({ state: 'settled', terminalPending: false })
}))
vi.mock('../../agent/launch-menu/use-tab-agent-menu-launch', () => ({
  useTabAgentMenuLaunch: () => vi.fn()
}))
vi.mock('@/components/terminal-pane/input/focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: vi.fn()
}))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: vi.fn()
}))
vi.mock('../../../store/index', () => ({
  useAppStore: { getState: () => ({ activeTabId: null, activeTabType: 'terminal' }) }
}))
vi.mock('../../agent/launch-menu/AgentMenuItems', () => ({ ProjectedAgentMenuItems: () => null }))
vi.mock('../../agent/launch-menu/OpenAgentSettingsMenuItem', () => ({
  OpenAgentSettingsMenuItem: () => null
}))
vi.mock('../create-entry/TabBarAgentPickerEntry', () => ({ TabBarAgentPickerEntry: () => null }))
vi.mock('./tab-bar-static-create-menu', () => ({ TabBarStaticCreateMenu: () => null }))
vi.mock('../menu-fit/NewTabMenuContent', async () => ({
  NewTabMenuContent: (await import('@/components/ui/dropdown-menu')).DropdownMenuContent
}))
vi.mock('../../bots/BotGroupNewThreadMenuItems', () => ({ BotGroupNewThreadMenuItems: () => null }))
vi.mock('@/components/contextual-tours/agent-sessions-tour-new-tab', () => ({
  advanceAgentSessionsTourPastNewTab: vi.fn()
}))
vi.mock('../../bots/use-bot-new-chat-launch', () => ({ useBotNewChatLaunch: () => launch }))
vi.mock('../../bots/BotAgentAvatar', () => ({ BotAgentAvatar: () => null }))
vi.mock('../../bots/bot-presentation', () => ({ botAgentLabel: () => 'Codex' }))
vi.mock('../../agent/launch-menu/agent-menu-row-presentation', () => ({
  chatUnavailableLabel: () => 'Unavailable'
}))
vi.mock('../../../../../shared/bots/bot-agent-choices', () => ({
  botNewChatAgents: () => [{ agent: 'codex', unavailable: null }]
}))

import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import { TabBarNewTabMenuContent } from './TabBarNewTabMenuContent'

const bot = { id: 'release-helper', name: 'Release helper', agent: 'claude' } as Bot

function BotHomePlusMenu(): React.JSX.Element {
  const createMenu = useTabBarCreateMenuController({
    worktreeId: 'folder:fw-release-helper',
    resolvedGroupId: 'group-1',
    terminalOnly: false,
    mobileEmulatorEnabled: false,
    managedBrowserCreationEnabled: false,
    mobileEmulatorCreationEnabled: false,
    workspaceHasSimulatorTab: false,
    showWindowsShellMenu: false,
    projectRuntimeShellMenuMode: 'hidden' as never,
    defaultWindowsShell: 'powershell.exe',
    defaultWindowsPowerShellImplementation: 'auto' as never,
    agentDetectionTarget: undefined,
    windowsTerminalCapabilities: {
      pwshAvailable: false,
      gitBashAvailable: false,
      wslAvailable: false,
      wslDistros: [],
      hostPlatform: 'darwin',
      isLoading: false
    },
    onNewTerminalTab: () => {},
    onNewBrowserTab: () => {}
  })
  return (
    <DropdownMenu
      open={createMenu.newTabMenuOpen}
      onOpenChange={createMenu.setNewTabMenuOpen}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <button aria-label="New tab">+</button>
      </DropdownMenuTrigger>
      <TabBarNewTabMenuContent
        props={
          { worktreeId: 'folder:fw-release-helper', onNewTerminalTab: () => {} } as TabBarProps
        }
        runtime={{ windowsTerminalCapabilities: {} } as TabBarRuntimeModel}
        createMenu={createMenu}
        itemProjection={{ activeUnifiedTabId: null } as TabBarItemProjection}
        activeClientHostedBrowserRowId={null}
        bot={bot}
        botGroup={null}
      />
    </DropdownMenu>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function openWithKeyboard(): Promise<HTMLElement> {
  const trigger = screen.getByRole('button', { name: 'New tab' })
  trigger.focus()
  await act(async () => {
    fireEvent.keyDown(trigger, { key: 'Enter' })
  })
  await screen.findByRole('menu')
  return trigger
}

it('a bot side chat its host is still starting leaves focus on +, not the page', async () => {
  render(<BotHomePlusMenu />)
  const trigger = await openWithKeyboard()
  const sideChat = await screen.findByRole('menuitem', { name: /Release helper · Codex/ })
  await act(async () => {
    fireEvent.click(sideChat)
  })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(launch.startSideChat).toHaveBeenCalledWith('codex')
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

it('New Home Chat leaves focus on + while its confirm and start are pending', async () => {
  render(<BotHomePlusMenu />)
  const trigger = await openWithKeyboard()
  const homeChat = await screen.findByRole('menuitem', { name: /New Home Chat/ })
  await act(async () => {
    fireEvent.click(homeChat)
  })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(launch.newHomeChat).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})
