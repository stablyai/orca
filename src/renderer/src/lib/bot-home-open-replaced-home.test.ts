import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'

const mocks = vi.hoisted(() => ({
  activations: [] as string[],
  catalog: [] as unknown[],
  rpcFails: false
}))

vi.mock('./agent-session/open/bot-thread-open-lifecycle', () => ({
  cancelPendingBotThreadOpen: () => undefined
}))
vi.mock('./agent-session/open/chat-open-intent', () => ({
  cancelPendingChatOpen: () => undefined,
  watchChatOpenIntent: () => ({
    navigate: (go: () => boolean) => go(),
    moved: () => false,
    stop: () => undefined
  })
}))
vi.mock('./agent-session/open/chat-open-still-wanted', () => ({
  watchChatOpenPickFence: () => ({
    stillWanted: () => true,
    setSessionId: () => undefined,
    resetBaseline: () => undefined,
    stop: () => undefined
  })
}))
vi.mock('./agent-session/open/shared-bot-chat-open', () => ({ openSharedBotChat: vi.fn() }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  sharedBotHostOf: () => null
}))
vi.mock('./agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: ({ sessionId }: { sessionId: string }) => {
    mocks.activations.push(sessionId)
    return true
  },
  activateStructuredAgentSessionTabOnOwner: vi.fn()
}))
vi.mock('./bot-catalog-snapshot', () => ({ readHostBots: () => mocks.catalog }))
vi.mock('./bot-host-refresh', () => ({ refreshBotHost: async () => undefined }))
vi.mock('./bot-hosts', () => ({
  botHostTarget: () => ({}),
  // The host answers with the Home as it is now.
  callBotRpc: async () => {
    if (mocks.rpcFails) {
      throw new Error('host unreachable')
    }
    return { sessionId: 'chat-B' }
  }
}))
vi.mock('./shared-bot-pending-open', () => ({
  readSharedBotPendingOpen: () => null,
  readSharedBotPendingOpenRevision: () => 0,
  rememberSharedBotOpen: vi.fn()
}))
vi.mock('./shared-bot-placeholder', () => ({ isSharedBotPlaceholder: () => false }))
vi.mock('./workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspace: () => true
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ getKnownWorktreeById: () => ({}) }) }
}))
vi.mock('@/store/slices/tabs/active-tab-selection', () => ({
  selectActiveTabForWorktree: () => null
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => null
}))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: () => undefined
}))
vi.mock('@/components/native-chat/drafts/native-chat-draft-scope', () => ({
  structuredAgentSessionDraftScopeKey: (id: string) => id
}))
vi.mock('@/components/native-chat/drafts/native-chat-draft-views', () => ({
  appendNativeChatDraftCache: () => undefined
}))

import { openBotHomeTab } from './bot-home-open'

const bot = (chatSessionId: string | null): Bot =>
  ({
    id: 'bot-1',
    hostId: 'local',
    folderWorkspaceId: 'bot-home-1',
    chatSessionId
  }) as unknown as Bot

describe('openBotHomeTab after the Home Chat is replaced', () => {
  beforeEach(() => {
    mocks.activations.length = 0
    mocks.rpcFails = false
  })

  it("switches to the catalog's Home, never to the caller's older copy of it", async () => {
    // The dialog holds the agent as it was when Home was chat-A; the catalog has moved on to chat-B.
    mocks.catalog = [bot('chat-B')]
    await openBotHomeTab(bot('chat-A'))
    expect(mocks.activations).toEqual(['chat-B'])
  })

  it("still switches to the catalog's Home, not the caller's older copy, when the host does not answer", async () => {
    mocks.catalog = [bot('chat-B')]
    mocks.rpcFails = true
    await openBotHomeTab(bot('chat-A')).catch(() => undefined)
    expect(mocks.activations).toEqual(['chat-B'])
  })

  it("uses the caller's copy when the catalog does not list the agent", async () => {
    mocks.catalog = []
    await openBotHomeTab(bot('chat-A'))
    expect(mocks.activations).toEqual(['chat-A', 'chat-B'])
  })
})
