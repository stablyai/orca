import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const callRuntimeRpc = vi.fn()
const sharedBotHostOf = vi.fn(() => null as null | { environmentId: string })
const focusGroup = vi.fn()
const activateTab = vi.fn()
const setActiveTabType = vi.fn()
const requestNativeChatComposerFocus = vi.fn()
const activateStructuredAgentSessionTabOnOwner = vi.fn(async () => undefined)

const storeState = {
  activeWorktreeId: 'folder:bot-1',
  activeGroupIdByWorktree: { 'folder:bot-1': 'g1' } as Record<string, string>,
  groupsByWorktree: {
    'folder:bot-1': [
      {
        id: 'g1',
        activeTabId: 'agent-session:chat-a',
        tabOrder: ['agent-session:chat-a', 'agent-session:chat-b']
      }
    ]
  } as Record<string, { id: string; activeTabId: string; tabOrder: string[] }[]>,
  unifiedTabsByWorktree: {
    'folder:bot-1': [
      {
        id: 'agent-session:chat-a',
        groupId: 'g1',
        contentType: 'agent-session',
        entityId: 'chat-a'
      },
      {
        id: 'agent-session:chat-b',
        groupId: 'g1',
        contentType: 'agent-session',
        entityId: 'chat-b'
      }
    ]
  } as Record<string, { id: string; groupId: string; contentType: string; entityId: string }[]>,
  focusGroup,
  activateTab,
  setActiveTabType
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({ sharedBotHostOf }))
vi.mock('@/lib/text-input/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTabOnOwner
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => storeState }
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreFieldsWhen: () => false
}))

const {
  acceptPhoneContinuation,
  checkPhoneContinuation,
  clearPhoneContinuationForWorktree,
  getPhoneContinuationOffer,
  resetPhoneContinuationStateForTests
} = await import('./phone-continuation')

const bot = {
  id: 'bot-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'bot-1'
} as Bot
const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)

describe('phone continuation renderer controller', () => {
  beforeEach(() => {
    resetPhoneContinuationStateForTests()
    vi.clearAllMocks()
    sharedBotHostOf.mockReturnValue(null)
    storeState.activeWorktreeId = workspaceId
    storeState.activeGroupIdByWorktree = { [workspaceId]: 'g1' }
    storeState.groupsByWorktree = {
      [workspaceId]: [
        {
          id: 'g1',
          activeTabId: 'agent-session:chat-a',
          tabOrder: ['agent-session:chat-a', 'agent-session:chat-b']
        }
      ]
    }
    storeState.unifiedTabsByWorktree = {
      [workspaceId]: [
        {
          id: 'agent-session:chat-a',
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'chat-a'
        },
        {
          id: 'agent-session:chat-b',
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'chat-b'
        }
      ]
    }
  })

  it('offers a newer open chat, switches desktop with callerOnly, and leaves phone untouched', async () => {
    storeState.unifiedTabsByWorktree = {
      [workspaceId]: [
        {
          id: 'agent-chat-tab-v1-a',
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'chat-a'
        },
        {
          id: 'agent-chat-tab-v1-b',
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'chat-b'
        }
      ]
    }
    storeState.groupsByWorktree = {
      [workspaceId]: [
        {
          id: 'g1',
          activeTabId: 'agent-chat-tab-v1-a',
          tabOrder: ['agent-chat-tab-v1-a', 'agent-chat-tab-v1-b']
        }
      ]
    }
    callRuntimeRpc.mockResolvedValue({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Phone chat',
      selectedAt: 5000
    })

    await checkPhoneContinuation(bot, workspaceId, 'agent-chat-tab-v1-a', 'chat-a')
    const offer = getPhoneContinuationOffer()
    expect(offer).toMatchObject({
      workspaceId,
      tabId: 'agent-chat-tab-v1-b',
      sessionId: 'chat-b',
      title: 'Phone chat',
      selectedAt: 5000,
      fromActiveTabId: 'agent-chat-tab-v1-a'
    })

    expect(await acceptPhoneContinuation(bot, offer!)).toBe(true)
    expect(getPhoneContinuationOffer()).toBeNull()
    expect(activateTab).toHaveBeenCalledWith('agent-chat-tab-v1-b', { worktreeId: workspaceId })
    expect(activateStructuredAgentSessionTabOnOwner).toHaveBeenCalledWith(
      workspaceId,
      'chat-b',
      { kind: 'local' },
      { callerOnly: true }
    )
  })

  it('drops stale responses when an explicit target or workspace switch happened in flight', async () => {
    let resolveRpc!: (value: unknown) => void
    callRuntimeRpc.mockReturnValue(
      new Promise((resolve) => {
        resolveRpc = resolve
      })
    )

    const pending = checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a')
    clearPhoneContinuationForWorktree(workspaceId)
    resolveRpc({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Late phone chat',
      selectedAt: 6000
    })
    await pending
    expect(getPhoneContinuationOffer()).toBeNull()
  })

  it('never calls RPC for shared bots and swallows offline errors without throwing', async () => {
    sharedBotHostOf.mockReturnValue({ environmentId: 'env-teammate' })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a')
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    sharedBotHostOf.mockReturnValue(null)
    callRuntimeRpc.mockRejectedValue(new Error('host offline'))
    await expect(
      checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a')
    ).resolves.toBeUndefined()
    expect(getPhoneContinuationOffer()).toBeNull()
  })

  it('surfaces the same selection only once even if ignored without clicking dismiss', async () => {
    callRuntimeRpc.mockResolvedValue({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()).not.toBeNull()

    // Ignore without clicking dismiss, then reopen the bot: B@5000 must not re-prompt.
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()).toBeNull()

    // A newer explicit phone pick still prompts once.
    callRuntimeRpc.mockResolvedValue({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 7000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()?.selectedAt).toBe(7000)
  })

  it('re-verifies live pick and context on click and refuses stale or unverifiable offers', async () => {
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const offer = getPhoneContinuationOffer()!
    expect(offer).not.toBeNull()

    // Phone moved to C before the user clicked stale offer B.
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-c',
      sessionId: 'chat-c',
      title: 'Chat C',
      selectedAt: 6000
    })
    expect(await acceptPhoneContinuation(bot, offer)).toBe(false)
    expect(activateTab).not.toHaveBeenCalled()
    expect(activateStructuredAgentSessionTabOnOwner).not.toHaveBeenCalled()

    // Cannot verify (offline/error) must also refuse to jump.
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 8000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const offer2 = getPhoneContinuationOffer()!
    callRuntimeRpc.mockRejectedValueOnce(new Error('offline'))
    expect(await acceptPhoneContinuation(bot, offer2)).toBe(false)
    expect(activateTab).not.toHaveBeenCalled()

    // Context moved (user switched active tab before clicking) must refuse to jump.
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 9000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const offer3 = getPhoneContinuationOffer()!
    storeState.groupsByWorktree[workspaceId]![0]!.activeTabId = 'agent-session:chat-c'
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 9000
    })
    expect(await acceptPhoneContinuation(bot, offer3)).toBe(false)
    expect(activateTab).not.toHaveBeenCalled()
  })
})
