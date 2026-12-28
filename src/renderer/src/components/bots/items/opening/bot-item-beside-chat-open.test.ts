import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { callBotRpc } from '@/lib/bot-hosts'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { suppressComposerFocusForItemOpen } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { beginItemChatFollow } from './bot-item-beside-chat-open'

const mockState = vi.hoisted((): { shownTab: Tab | null; frontTab: Tab | null } => ({
  shownTab: null,
  frontTab: null
}))

vi.mock('@/lib/bot-hosts', () => ({
  botTarget: vi.fn((bot: Bot) => ({ kind: 'local', hostId: bot.hostId })),
  callBotRpc: vi.fn(async () => ({ answerSessionId: 'session-ask' }))
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  openDesktopStructuredSession: vi.fn(async () => true)
}))
vi.mock('@/lib/agent-session/open/session-open-deps', () => ({
  sessionOpenDeps: vi.fn(() => ({ activate: vi.fn(() => true) }))
}))
vi.mock('@/lib/agent-session/open/bot-thread-open-lifecycle', () => ({
  botThreadOpenRevision: vi.fn(() => 0),
  cancelPendingBotThreadOpen: vi.fn()
}))
vi.mock('@/lib/agent-session/open/chat-open-intent', () => ({
  watchChatOpenIntent: vi.fn(() => ({
    moved: () => false,
    navigate: (fn: () => void) => fn(),
    stop: vi.fn()
  }))
}))
vi.mock('@/lib/agent-session/open/twin-row-session-focus', () => ({
  focusOpenSessionInTwinRow: vi.fn(() => false)
}))
vi.mock('@/lib/pane-manager/pane-focus/focused-pane-rim-flash', () => ({
  flashChatPaneRim: vi.fn()
}))
vi.mock(
  '@/runtime/native-chat/session-ownership/structured-agent-session-owner',
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>()
    return {
      ...actual,
      structuredAgentSessionOwnerForTab: vi.fn(() => 'local')
    }
  }
)
vi.mock('@/lib/focused-chat-workers', () => ({
  selectFocusedChatTab: vi.fn(() => mockState.shownTab)
}))
vi.mock('@/store/slices/tabs/active-tab-selection', () => ({
  selectFrontTab: vi.fn(() => mockState.frontTab)
}))
vi.mock('@/lib/shared-bot-placeholder', () => ({
  isSharedBotPlaceholder: vi.fn(() => false)
}))
vi.mock('@/lib/workspace/creation/worktree-creation-surface', () => ({
  selectWorkspaceShown: vi.fn(() => true)
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    isWorkspaceOwnedByThisWindow: vi.fn(() => true),
    isTabOwnedByThisWindow: vi.fn(() => true)
  }
})
vi.mock('@/lib/text-input/focus/native-chat-composer-focus-intent', () => ({
  markItemChatReveal: vi.fn(() => vi.fn()),
  suppressComposerFocusForItemOpen: vi.fn(() => vi.fn())
}))
vi.mock('../../chats/bot-session-open', () => ({
  openBotChatTab: vi.fn(async () => true)
}))

const BOT: Bot = stampBotHost(
  LOCAL_EXECUTION_HOST_ID,
  makeTestBot({ id: 'bot-1', name: 'Test Bot', folderWorkspaceId: 'fw-bot-1' })
)

const HOME = folderWorkspaceKey(BOT.folderWorkspaceId)
const CURRENT_TAB: Tab = {
  id: 'tab-current',
  entityId: 'session-current',
  groupId: 'group-1',
  worktreeId: HOME,
  contentType: 'agent-session',
  label: 'Current chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

const initialState = useAppStore.getState()
const baseSettings: GlobalSettings = getDefaultSettings('/tmp/orca-test')

function setSettings(overrides: Partial<GlobalSettings>): void {
  useAppStore.setState({
    settings: {
      ...baseSettings,
      ...overrides
    }
  })
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockState.shownTab = CURRENT_TAB
  mockState.frontTab = CURRENT_TAB
  useAppStore.setState({
    ...initialState,
    rightSidebarOpen: true,
    rightSidebarTab: 'bot-activity',
    rightSidebarEffectiveTab: 'bot-activity',
    unifiedTabsByWorktree: { [HOME]: [] }
  })
  vi.stubGlobal('window', {
    ...globalThis.window,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
})

describe('beginItemChatFollow', () => {
  it('follows the asking chat by default when botItemFollowChat is unset', async () => {
    setSettings({ botItemFollowChat: undefined })

    const follow = beginItemChatFollow(BOT, 'item-1')
    expect(follow).toBeDefined()
    follow?.show()
    await flush()

    expect(callBotRpc).toHaveBeenCalledWith(
      BOT,
      'bots.items.chatOpenTarget',
      { item: 'item-1', answerForBot: 'bot-1' },
      { timeoutMs: 2000 }
    )
    expect(openDesktopStructuredSession).toHaveBeenCalledWith(
      { kind: 'history', structuredSession: { sessionId: 'session-ask', workspaceId: HOME } },
      expect.objectContaining({ allowPairedRedirect: false })
    )
  })

  it('follows the asking chat when botItemFollowChat is true', async () => {
    setSettings({ botItemFollowChat: true })

    const follow = beginItemChatFollow(BOT, 'item-2')
    expect(follow).toBeDefined()
    follow?.show()
    await flush()

    expect(callBotRpc).toHaveBeenCalledTimes(1)
    expect(openDesktopStructuredSession).toHaveBeenCalledTimes(1)
  })

  it('returns undefined and skips chat switching when botItemFollowChat is false', async () => {
    setSettings({ botItemFollowChat: false })

    expect(beginItemChatFollow(BOT, 'item-3', false)).toBeUndefined()
    expect(beginItemChatFollow(BOT, 'item-3', true)).toBeUndefined()
    await flush()

    expect(suppressComposerFocusForItemOpen).not.toHaveBeenCalled()
    expect(callBotRpc).not.toHaveBeenCalled()
    expect(openDesktopStructuredSession).not.toHaveBeenCalled()
  })

  it('cancels a pending follow when a disabled follow begins', async () => {
    setSettings({ botItemFollowChat: true })
    const release = vi.fn()
    vi.mocked(suppressComposerFocusForItemOpen).mockReturnValueOnce(release)

    const active = beginItemChatFollow(BOT, 'item-4')
    expect(active).toBeDefined()

    setSettings({ botItemFollowChat: false })
    expect(beginItemChatFollow(BOT, 'item-5')).toBeUndefined()
    expect(release).toHaveBeenCalledTimes(1)

    active?.show()
    await flush()
    expect(callBotRpc).not.toHaveBeenCalled()
  })
})
