// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { NUMBER_SHORTCUT_EVENTS } from '#shared/keybindings/number-shortcut-events'
import { registerBotNumberShortcuts } from './bot-number-shortcuts'
import { assignBotSlot } from './bot-number-slots'

type TestBot = { id: string; hostId: 'local'; folderWorkspaceId: string; name: string }

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  bots: [] as TestBot[],
  currentBot: null as TestBot | null,
  frontTab: null as Record<string, unknown> | null,
  openBotHomeTab: vi.fn(async (..._args: unknown[]) => true),
  openBotSession: vi.fn()
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/store/slices/tabs/active-tab-selection', () => ({
  selectFrontTab: () => mocks.frontTab,
  selectActiveTabForWorktree: () => null
}))
vi.mock('@/lib/bot-catalog', () => ({
  openBotHomeTab: mocks.openBotHomeTab,
  readBots: () => mocks.bots,
  readBotsEnabled: () => true
}))
vi.mock('@/lib/bot-host-views', () => ({ isBotHostDown: () => false }))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`
}))
vi.mock('@/lib/overlay-interaction/visible-overlay', () => ({ hasVisibleOverlay: () => false }))
vi.mock('@/lib/workspace/ownership/recorded-workspace-owner', () => ({
  hostlessChatsAreLocal: () => () => true
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isMainWindow: () => true
}))
vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({
  findBotForChatTab: () => mocks.currentBot
}))
vi.mock('./chats/bot-session-open', () => ({ openBotSession: mocks.openBotSession }))
vi.mock('#shared/bots/chats/bot-home-tab', () => ({ isBotSideChatTab: () => false }))
vi.mock('#shared/bots/groups/bot-group', () => ({ isBotGroupMemberSession: () => false }))
vi.mock('#shared/workspace/identity/workspace-scope', () => ({
  folderWorkspaceKey: (id: string) => `folder:${id}`
}))

const PROFILE = 'profile-1'
const BOT: TestBot = {
  id: 'bot-1',
  hostId: 'local',
  folderWorkspaceId: 'home-1',
  name: 'Bot One'
}

beforeEach(() => {
  localStorage.clear()
  mocks.bots = [BOT]
  mocks.currentBot = BOT
  mocks.frontTab = {
    id: 'tab-1',
    contentType: 'agent-session',
    entityId: 'home-session-1',
    worktreeId: 'folder:home-1',
    executionHostId: 'local'
  }
  mocks.state = {
    activeModal: 'none',
    activePendingCreationId: null,
    activeOrcaProfileId: PROFILE,
    activeView: 'terminal',
    startPages: [],
    unifiedTabsByWorktree: {},
    groupsByWorktree: {}
  }
  assignBotSlot(PROFILE, BOT, 0)
  mocks.openBotHomeTab.mockClear()
  mocks.openBotSession.mockClear()
})

function installShortcuts(): () => void {
  const unsubs: (() => void)[] = []
  registerBotNumberShortcuts(unsubs)
  return () => unsubs.forEach((unsubscribe) => unsubscribe())
}

function press(kind: 'workspace' | 'tab', index: number): UIEvent {
  const event = new UIEvent(NUMBER_SHORTCUT_EVENTS[kind], { cancelable: true, detail: index })
  window.dispatchEvent(event)
  return event
}

it('preserves Start page digit routes while it covers the still-selected bot chat', () => {
  mocks.state.startPages = [{ shown: true }]
  const cleanup = installShortcuts()
  try {
    expect(press('workspace', 0).defaultPrevented).toBe(false)
    expect(press('tab', 1).defaultPrevented).toBe(false)
    expect(mocks.openBotHomeTab).not.toHaveBeenCalled()
    expect(mocks.openBotSession).not.toHaveBeenCalled()
  } finally {
    cleanup()
  }
})

it('still switches to an assigned bot from a visible bot chat', () => {
  const cleanup = installShortcuts()
  try {
    expect(press('workspace', 0).defaultPrevented).toBe(true)
    expect(mocks.openBotHomeTab).toHaveBeenCalledTimes(1)
  } finally {
    cleanup()
  }
})
