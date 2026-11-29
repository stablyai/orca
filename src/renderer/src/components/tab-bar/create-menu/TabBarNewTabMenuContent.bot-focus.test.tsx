// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../../shared/bot-types'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { TabBarItemProjection } from '../model/use-tab-bar-item-projection'
import type { TabBarCreateEntryProps } from '../create-entry/tab-create-entry-props'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'

const mocks = vi.hoisted(() => {
  const state = {
    activeTabId: null,
    activeTabType: 'terminal',
    settings: { skipNewHomeChatConfirm: false, agentCmdOverrides: undefined },
    updateSettings: vi.fn(),
    openSettingsPage: vi.fn(),
    openSettingsTarget: vi.fn(),
    setContextualToursBlockingSurfaceVisible: vi.fn()
  }
  return { state, startAndOpenBotChat: vi.fn() }
})

// The + menu's real content, controller, bot rows, search entry point, New Home Chat confirmation
// and launch hook. Stubbed: the host call (the start never matters here, only where focus goes),
// the search box's own UI (its results are the real bot chat options), and unrelated rows.
vi.mock('../../agent/use-agent-launch-picker-inventory', () => ({
  useAgentLaunchPickerInventorySource: () => ({})
}))
vi.mock('../../agent/agent-picker-inventory-source', () => ({
  useAgentPickerInventoryEntries: () => []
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
  useAppStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))
vi.mock('../../agent/launch-menu/AgentMenuItems', () => ({ ProjectedAgentMenuItems: () => null }))
vi.mock('../../agent/launch-menu/OpenAgentSettingsMenuItem', () => ({
  OpenAgentSettingsMenuItem: () => null
}))
// An unrelated row that opens something with no focus of its own, like a browser tab.
vi.mock('./tab-bar-static-create-menu', async () => {
  const { DropdownMenuItem } = await import('@/components/ui/dropdown-menu')
  return {
    TabBarStaticCreateMenu: () => (
      <DropdownMenuItem onSelect={() => {}}>New Browser</DropdownMenuItem>
    )
  }
})
// The search box's results as buttons, submitted as its Enter submits them; plus a switch to an
// open tab, whose focus is queued for after the menu closes.
vi.mock('../create-entry/TabBarCreateEntry', () => ({
  default: ({
    agentOptions = [],
    onLaunchAgentOption,
    onDidOpenEntry,
    onQueueSwitchFocus
  }: TabBarCreateEntryProps) => (
    <div>
      {agentOptions.map((option) => (
        <button
          key={option.id}
          onClick={() => {
            const accepted = onLaunchAgentOption?.(option)
            if (accepted !== false) {
              onDidOpenEntry?.()
            }
          }}
        >
          {`Search result: ${option.label}`}
        </button>
      ))}
      <button
        onClick={() => {
          onQueueSwitchFocus?.(() => document.getElementById('notes-tab')?.focus())
          onDidOpenEntry?.()
        }}
      >
        Search result: Notes tab
      </button>
    </div>
  )
}))
vi.mock('../menu-fit/NewTabMenuContent', async () => ({
  NewTabMenuContent: (await import('@/components/ui/dropdown-menu')).DropdownMenuContent
}))
vi.mock('../../bots/BotGroupNewThreadMenuItems', () => ({ BotGroupNewThreadMenuItems: () => null }))
vi.mock('@/components/contextual-tours/agent-sessions-tour-new-tab', () => ({
  advanceAgentSessionsTourPastNewTab: vi.fn()
}))
vi.mock('../../bots/bot-session-open', () => ({ startAndOpenBotChat: mocks.startAndOpenBotChat }))
vi.mock('@/lib/bot-catalog', () => ({ newBotHomeChat: vi.fn(), startBotSession: vi.fn() }))
vi.mock('../../bots/BotAgentAvatar', () => ({ BotAgentAvatar: () => null }))
vi.mock('../../bots/bot-presentation', () => ({
  botAgentLabel: () => 'Codex',
  botErrorMessage: () => 'Something went wrong. Try again.'
}))
vi.mock('../../agent/launch-menu/agent-menu-row-presentation', () => ({
  chatUnavailableLabel: () => 'Unavailable'
}))
vi.mock('../../../../../shared/bots/bot-agent-choices', () => ({
  botNewChatAgents: () => [{ agent: 'codex', unavailable: null }]
}))

import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import { TabBarNewTabMenuContent } from './TabBarNewTabMenuContent'
import { useNewTabTrigger } from './new-tab-trigger'

const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}
const WORKSPACE_ID = 'folder:fw-release-helper'
const noop = (): void => {}
const windowsTerminalCapabilities: WindowsTerminalCapabilities = {
  pwshAvailable: false,
  gitBashAvailable: false,
  wslAvailable: false,
  wslDistros: [],
  hostPlatform: 'darwin',
  isLoading: false
}
const tabBarProps: TabBarProps = {
  tabs: [],
  activeTabId: null,
  worktreeId: WORKSPACE_ID,
  expandedPaneByTabId: {},
  onActivate: noop,
  onClose: noop,
  onCloseOthers: noop,
  onCloseToRight: noop,
  onCloseToLeft: noop,
  onNewTerminalTab: noop,
  onNewBrowserTab: noop,
  onOpenEntry: async () => {},
  onSetCustomTitle: noop,
  onSetTabColor: noop,
  onTogglePaneExpand: noop
}
const runtime: TabBarRuntimeModel = {
  generatedTabTitlesEnabled: false,
  mobileEmulatorEnabled: false,
  showMobileEmulatorIntroCallout: false,
  unifiedTabs: [],
  pinTab: noop,
  unpinTab: noop,
  defaultWindowsShell: 'powershell.exe',
  agentDetectionTarget: undefined,
  defaultWindowsPowerShellImplementation: 'auto',
  windowsTerminalCapabilities,
  showWindowsShellMenu: false,
  projectRuntimeShellMenuMode: null,
  resolvedGroupId: 'group-1',
  statusByRelativePath: new Map(),
  unifiedTabByVisibleId: new Map(),
  workspaceHasSimulatorTab: false,
  toggleTabViewMode: noop,
  nativeChatTranscriptIsLocalReadable: true,
  managedBrowserCreationEnabled: false,
  mobileEmulatorCreationEnabled: false,
  tabAgentTypesByTabId: {},
  nativeChatTabWideFallbackUnsafeTabsById: {}
}
const itemProjection: TabBarItemProjection = {
  orderedItems: [],
  sortableIds: [],
  dropIndicatorByVisibleId: new Map(),
  hoveredInsertion: null,
  activeVisibleTabId: null,
  activeUnifiedTabId: null,
  tabStripLayoutKey: ''
}

function BotHomePlusMenu(): React.JSX.Element {
  const createMenu = useTabBarCreateMenuController({
    worktreeId: WORKSPACE_ID,
    resolvedGroupId: runtime.resolvedGroupId,
    terminalOnly: false,
    mobileEmulatorEnabled: false,
    managedBrowserCreationEnabled: false,
    mobileEmulatorCreationEnabled: false,
    workspaceHasSimulatorTab: false,
    showWindowsShellMenu: false,
    projectRuntimeShellMenuMode: null,
    defaultWindowsShell: runtime.defaultWindowsShell,
    defaultWindowsPowerShellImplementation: 'auto',
    agentDetectionTarget: undefined,
    windowsTerminalCapabilities,
    onNewTerminalTab: noop,
    onNewBrowserTab: noop
  })
  const newTabTrigger = useNewTabTrigger(createMenu.setNewTabMenuOpen)
  return (
    <ConfirmationDialogProvider>
      <button id="notes-tab">Notes</button>
      <DropdownMenu
        open={createMenu.newTabMenuOpen}
        onOpenChange={newTabTrigger.onOpenChange}
        modal={false}
      >
        <DropdownMenuTrigger asChild>
          <button ref={newTabTrigger.ref} aria-label="New tab">
            +
          </button>
        </DropdownMenuTrigger>
        <TabBarNewTabMenuContent
          props={tabBarProps}
          runtime={runtime}
          createMenu={createMenu}
          itemProjection={itemProjection}
          activeClientHostedBrowserRowId={null}
          bot={bot}
          botGroup={null}
          newTabTrigger={newTabTrigger}
        />
      </DropdownMenu>
    </ConfirmationDialogProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.state.settings.skipNewHomeChatConfirm = false
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function plus(): HTMLElement {
  return screen.getByRole('button', { name: 'New tab' })
}

async function openWithKeyboard(): Promise<void> {
  plus().focus()
  await act(async () => {
    fireEvent.keyDown(plus(), { key: 'Enter' })
  })
  await screen.findByRole('menu')
}

async function pick(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element)
  })
}

async function menuClosed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}

it('a side chat picked from the list leaves focus on + while its host starts it', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: /Release helper · Codex/ }))
  await menuClosed()
  expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(document.activeElement).toBe(plus()))
})

it('a side chat picked from the search results leaves focus on + too', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('button', { name: 'Search result: New Codex Chat' }))
  await menuClosed()
  expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(document.activeElement).toBe(plus()))
})

it('New Home Chat: the confirmation keeps focus as the menu closes, and Cancel hands it back to +', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: /New Home Chat/ }))
  await menuClosed()
  const dialog = await screen.findByRole('dialog')
  const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
  await waitFor(() => expect(document.activeElement).toBe(cancel))
  await pick(cancel)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(plus()))
  expect(mocks.startAndOpenBotChat).not.toHaveBeenCalled()
})

it('New Home Chat from the search results: confirming hands focus to + while the host starts it', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('button', { name: 'Search result: New Home Chat' }))
  await menuClosed()
  const dialog = await screen.findByRole('dialog')
  await pick(within(dialog).getByRole('button', { name: 'New Home Chat' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(plus()))
  expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1)
})

it('Escape on the confirmation hands focus back to + as well', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: /New Home Chat/ }))
  const dialog = await screen.findByRole('dialog')
  await act(async () => {
    fireEvent.keyDown(dialog, { key: 'Escape' })
  })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(plus()))
  expect(mocks.startAndOpenBotChat).not.toHaveBeenCalled()
})

it('New Home Chat with the confirmation turned off leaves focus on +', async () => {
  mocks.state.settings.skipNewHomeChatConfirm = true
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: /New Home Chat/ }))
  await menuClosed()
  await waitFor(() => expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(document.activeElement).toBe(plus()))
})

it('a later open of the menu never inherits a bot pick: other picks keep their own focus', async () => {
  render(<BotHomePlusMenu />)
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: /Release helper · Codex/ }))
  await menuClosed()
  await waitFor(() => expect(document.activeElement).toBe(plus()))

  // A switch to an open tab: its own queued focus wins, not +.
  await openWithKeyboard()
  await pick(await screen.findByRole('button', { name: 'Search result: Notes tab' }))
  await menuClosed()
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById('notes-tab')))

  // A row with no focus of its own: nothing pulls focus back to +.
  await openWithKeyboard()
  await pick(await screen.findByRole('menuitem', { name: 'New Browser' }))
  await menuClosed()
  // The close's focus restore was prevented and nothing claimed focus: it rests on the page.
  await waitFor(() => expect(document.activeElement).toBe(document.body))
  expect(document.activeElement).not.toBe(plus())
})
