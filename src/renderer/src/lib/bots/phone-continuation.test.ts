import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

const callRuntimeRpc = vi.fn()
const sharedBotHostOf = vi.fn<() => { environmentId: string } | null>(() => null)
const activateStructuredAgentSessionTab = vi.fn(() => true)
const getKnownExecutionHostIdForWorktree = vi.fn<() => string | null>(() => LOCAL_EXECUTION_HOST_ID)

const storeState: {
  activeView: string
  activeWorktreeId: string
  activeWorkspaceKey: string | null
  activeWorkspaceExecutionHostId: string | null
  activePendingCreationId: string | null
  activeOrcaProfileId: string | null
  activeGroupIdByWorktree: Record<string, string>
  groupsByWorktree: Record<string, { id: string; activeTabId: string; tabOrder: string[] }[]>
  unifiedTabsByWorktree: Record<
    string,
    { id: string; groupId: string; contentType: string; entityId: string }[]
  >
} = {
  activeView: 'terminal',
  activeWorktreeId: 'folder:bot-1',
  activeWorkspaceKey: 'folder:bot-1',
  activeWorkspaceExecutionHostId: null,
  activePendingCreationId: null,
  activeOrcaProfileId: null,
  activeGroupIdByWorktree: { 'folder:bot-1': 'g1' },
  groupsByWorktree: {
    'folder:bot-1': [
      {
        id: 'g1',
        activeTabId: 'agent-session:chat-a',
        tabOrder: ['agent-session:chat-a', 'agent-session:chat-b']
      }
    ]
  },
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
  }
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({ sharedBotHostOf }))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree
}))
const storeListeners = new Set<(state: typeof storeState, prev: typeof storeState) => void>()

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => storeState,
    subscribe: (listener: (state: typeof storeState, prev: typeof storeState) => void) => {
      storeListeners.add(listener)
      return () => storeListeners.delete(listener)
    }
  }
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreFieldsWhen: () => false
}))

const {
  acceptPhoneContinuation,
  checkPhoneContinuation,
  clearPhoneContinuationForWorktree,
  getPhoneContinuationOffer,
  markPhoneContinuationShown,
  recordDesktopLocalTabPick,
  resetPhoneContinuationStateForTests
} = await import('./phone-continuation')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: phone-continuation only reads id, hostId, and folderWorkspaceId on Bot.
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
    callRuntimeRpc.mockReset()
    sharedBotHostOf.mockReturnValue(null)
    getKnownExecutionHostIdForWorktree.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    storeListeners.clear()
    storeState.activeView = 'terminal'
    storeState.activeWorktreeId = workspaceId
    storeState.activeWorkspaceKey = workspaceId
    storeState.activeWorkspaceExecutionHostId = null
    storeState.activePendingCreationId = null
    storeState.activeOrcaProfileId = null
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
    expect(activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: workspaceId,
      tabId: 'agent-chat-tab-v1-b',
      sessionId: 'chat-b',
      target: { kind: 'local' },
      callerOnly: true
    })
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
    markPhoneContinuationShown(getPhoneContinuationOffer()!)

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
    expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()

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
    expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()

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
    expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it('aborts in-flight acceptance when leaving the bot view for Tasks (5115245366)', async () => {
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const offer = getPhoneContinuationOffer()!
    expect(offer).not.toBeNull()

    let resolveVerify!: (value: unknown) => void
    callRuntimeRpc.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerify = resolve
      })
    )
    const pendingAccept = acceptPhoneContinuation(bot, offer)
    const prev = { ...storeState }
    storeState.activeView = 'tasks'
    for (const listener of storeListeners) {
      listener(storeState, prev)
    }
    // Even returning to terminal before RPC resolves must not revive the cancelled accept.
    const prevTasks = { ...storeState }
    storeState.activeView = 'terminal'
    for (const listener of storeListeners) {
      listener(storeState, prevTasks)
    }
    resolveVerify({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    expect(await pendingAccept).toBe(false)
    expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it('aborts in-flight acceptance when an explicit shown-chat clear runs (5115245362)', async () => {
    callRuntimeRpc.mockResolvedValueOnce({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const offer = getPhoneContinuationOffer()!

    let resolveVerify!: (value: unknown) => void
    callRuntimeRpc.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerify = resolve
      })
    )
    const pendingAccept = acceptPhoneContinuation(bot, offer)
    clearPhoneContinuationForWorktree(workspaceId)
    resolveVerify({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    expect(await pendingAccept).toBe(false)
    expect(activateStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it('does not deduplicate an offer until it is actually shown (5115245370)', async () => {
    callRuntimeRpc.mockResolvedValue({
      tabId: 'agent-session:chat-b',
      sessionId: 'chat-b',
      title: 'Chat B',
      selectedAt: 5000
    })
    // First check while Chats panel is hidden or searching (not yet marked shown).
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()).not.toBeNull()

    // Reopening before the banner ever mounted must still offer B@5000.
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    const shownOffer = getPhoneContinuationOffer()
    expect(shownOffer).toMatchObject({
      sessionId: 'chat-b',
      selectedAt: 5000
    })

    // Once the banner actually mounts and marks it shown, reopening suppresses B@5000.
    markPhoneContinuationShown(shownOffer!)
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()).toBeNull()
  })

  it('persists non-chat desktop picks via host RPC, waits for in-flight writes, and survives reset (5120523677)', async () => {
    let resolveRecord!: (value: boolean) => void
    callRuntimeRpc.mockImplementation((_target: unknown, method: string) => {
      if (method === 'session.tabs.recordDesktopPick') {
        return new Promise<boolean>((resolve) => {
          resolveRecord = resolve
        })
      }
      return Promise.resolve(null)
    })

    // In-flight accept is cancelled when user clicks a local non-chat tab.
    recordDesktopLocalTabPick(workspaceId)
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      expect.anything(),
      'session.tabs.recordDesktopPick',
      { worktree: `id:${workspaceId}` }
    )
    // checkPhoneContinuation waits for the in-flight desktop pick before querying phonePick.
    const pendingCheck = checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    resolveRecord(true)
    await pendingCheck
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpc.mock.calls[1]?.[1]).toBe('session.tabs.phonePick')
    expect(getPhoneContinuationOffer()).toBeNull()

    // After renderer reset, host-side comparison still returns null for older B@5000.
    resetPhoneContinuationStateForTests()
    callRuntimeRpc.mockResolvedValue(null)
    await checkPhoneContinuation(bot, workspaceId, 'agent-session:chat-a', 'chat-a')
    expect(getPhoneContinuationOffer()).toBeNull()

    // Non-folder worktrees and shared bot hosts never emit recordDesktopPick.
    callRuntimeRpc.mockClear()
    recordDesktopLocalTabPick('repo-1::main')
    sharedBotHostOf.mockReturnValue({ environmentId: 'env-shared' })
    recordDesktopLocalTabPick(workspaceId)
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })
})
