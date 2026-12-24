// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  settleAgentChatMessageFocus,
  useAgentChatMessageFocusTarget
} from './agent-chat-message-focus-target'

type MockTab = {
  id: string
  worktreeId: string
  groupId: string
  contentType: string
  entityId: string
}

const mocks = vi.hoisted(() => {
  const state: {
    activeView: string
    activeWorkspaceKey: string | null
    activeWorktreeId: string | null
    activePendingCreationId: string | null
    pendingWorktreeCreations: Record<string, unknown>
    activeGroupIdByWorktree: Record<string, string>
    groupsByWorktree: Record<
      string,
      { id: string; worktreeId: string; activeTabId: string | null }[]
    >
    unifiedTabsByWorktree: Record<string, readonly MockTab[]>
    worktreesByRepo: Record<string, readonly unknown[]>
  } = {
    activeView: 'terminal',
    activeWorkspaceKey: null,
    activeWorktreeId: null,
    activePendingCreationId: null,
    pendingWorktreeCreations: {},
    activeGroupIdByWorktree: {},
    groupsByWorktree: {},
    unifiedTabsByWorktree: {},
    worktreesByRepo: {}
  }
  return {
    activateAndRevealWorkspace: vi.fn(() => true),
    activateStructuredAgentSessionTab: vi.fn(() => true),
    activateAiVaultStructuredSession: vi.fn<
      (
        session: { structuredSession: { workspaceId: string; sessionId: string } },
        options?: {
          deps?: { signal?: AbortSignal; current?: () => boolean }
          current?: () => boolean
        }
      ) => Promise<boolean>
    >(async () => true),
    state
  }
})

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: mocks.activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab: (
    byWorktree: Record<string, readonly { id: string; contentType: string; entityId?: string }[]>,
    target: { workspaceId: string; sessionId: string }
  ) =>
    byWorktree[target.workspaceId]?.find(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === target.sessionId
    ) ?? null
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activateAiVaultStructuredSession
}))
vi.mock('@/lib/agent-session/open/session-open-deps', () => ({
  sessionOpenDeps: (signal?: AbortSignal) =>
    signal ? { signal, current: () => !signal.aborted } : undefined
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  structuredAgentSessionOwnerForTab: () => LOCAL_EXECUTION_HOST_ID
}))
vi.mock('@/store/slices/worktrees/listing/detected-worktree-meta', () => ({
  findKnownWorktreeById: () => ({ hostId: LOCAL_EXECUTION_HOST_ID })
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.state }
}))

import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { withChatOpenPickFence } from './chat-open-still-wanted'
import { focusAgentChat } from './focus-agent-chat'

function setActiveChatTab(
  worktreeId: string,
  tabId: string,
  entityId: string,
  view = 'terminal',
  contentType = 'agent-session'
) {
  mocks.state.activeView = view
  mocks.state.activeWorkspaceKey = worktreeWorkspaceKey(worktreeId)
  mocks.state.activeWorktreeId = worktreeId
  mocks.state.activeGroupIdByWorktree = { [worktreeId]: 'g1' }
  mocks.state.groupsByWorktree = { [worktreeId]: [{ id: 'g1', worktreeId, activeTabId: tabId }] }
  mocks.state.unifiedTabsByWorktree = {
    [worktreeId]: [{ id: tabId, worktreeId, groupId: 'g1', contentType, entityId }]
  }
}

afterEach(() => {
  mocks.activateAndRevealWorkspace.mockReset().mockReturnValue(true)
  mocks.activateStructuredAgentSessionTab.mockReset().mockReturnValue(true)
  mocks.activateAiVaultStructuredSession.mockReset().mockResolvedValue(true)
  mocks.state.activeView = 'terminal'
  mocks.state.activeWorkspaceKey = null
  mocks.state.activeWorktreeId = null
  mocks.state.activePendingCreationId = null
  mocks.state.pendingWorktreeCreations = {}
  mocks.state.activeGroupIdByWorktree = {}
  mocks.state.groupsByWorktree = {}
  mocks.state.unifiedTabsByWorktree = {}
  useAgentChatMessageFocusTarget.setState({ target: null })
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.useRealTimers()
})

describe('focusAgentChat', () => {
  it('delegates to the tab owner window instead of reporting focused: true or dropping messageId', async () => {
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'wt-1')
    setActiveChatTab('wt-1', 'agent-chat-tab-v1-99', 'sess-1')
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [ws]: 'main' },
        splitByWorkspace: {
          [ws]: [
            {
              windowKey: 'tab-win-2',
              tabIds: ['agent-chat-tab-v1-99'],
              agentSessionIds: ['sess-1']
            }
          ]
        }
      },
      { hydrated: true }
    )

    const result = await focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'agent-session:sess-1',
      messageId: 'msg-42'
    })

    expect(result).toEqual({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'tab-win-2',
      delegateTabId: 'agent-chat-tab-v1-99'
    })
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(mocks.activateStructuredAgentSessionTab).not.toHaveBeenCalled()
    expect(useAgentChatMessageFocusTarget.getState().target).toBeNull()
  })

  it('delegates when the tab is closed locally and another window owns the workspace', async () => {
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'wt-2')
    setWindowOwnershipSnapshot(
      { claims: [], ownerByWorkspace: { [ws]: 'project-win-1' } },
      { hydrated: true }
    )

    const result = await focusAgentChat({
      worktreeId: 'wt-2',
      sessionId: 'sess-2',
      tabId: 'agent-session:sess-2',
      messageId: 'msg-7'
    })

    expect(result).toEqual({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'project-win-1'
    })
    expect(mocks.activateAiVaultStructuredSession).not.toHaveBeenCalled()
    expect(useAgentChatMessageFocusTarget.getState().target).toBeNull()
  })

  it('skips message scroll wait when remaining timeoutMs is exhausted and bounds shorter budgets', async () => {
    vi.useFakeTimers()
    setActiveChatTab('wt-1', 'tab-1', 'sess-1')

    const immediate = await focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'tab-1',
      messageId: 'msg-1',
      timeoutMs: 0
    })
    expect(immediate).toEqual({ focused: true, scrolledToMessage: false })
    expect(useAgentChatMessageFocusTarget.getState().target).toBeNull()

    const bounded = focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'tab-1',
      messageId: 'msg-1',
      timeoutMs: 1_500
    })
    expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-1')
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(bounded).resolves.toEqual({ focused: true, scrolledToMessage: false })
  })

  it('returns focused: false when the user switches away while awaiting message scroll', async () => {
    setActiveChatTab('wt-1', 'tab-1', 'sess-1')
    const pending = focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'tab-1',
      messageId: 'msg-42'
    })
    const scrollTarget = useAgentChatMessageFocusTarget.getState().target!
    expect(scrollTarget).not.toBeNull()

    // User switches to another chat session before scrolling settles.
    setActiveChatTab('wt-2', 'tab-2', 'sess-other')
    settleAgentChatMessageFocus(scrollTarget, true)
    await expect(pending).resolves.toEqual({ focused: false, scrolledToMessage: false })

    // Also returns focused: false if the user leaves the terminal view (e.g. board/settings).
    setActiveChatTab('wt-1', 'tab-1', 'sess-1')
    const viewSwitch = focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'tab-1',
      messageId: 'msg-43'
    })
    const viewTarget = useAgentChatMessageFocusTarget.getState().target!
    mocks.state.activeView = 'board'
    settleAgentChatMessageFocus(viewTarget, false)
    await expect(viewSwitch).resolves.toEqual({ focused: false, scrolledToMessage: false })

    // Still returns focused: true, scrolledToMessage: true when the target chat remains active.
    mocks.activateAndRevealWorkspace.mockClear()
    mocks.activateStructuredAgentSessionTab.mockClear()
    setActiveChatTab('wt-1', 'tab-1', 'sess-1')
    const stayed = focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'tab-1',
      messageId: 'msg-44'
    })
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('wt-1', {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(mocks.activateStructuredAgentSessionTab).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      sessionId: 'sess-1',
      flashPane: true
    })
    settleAgentChatMessageFocus(useAgentChatMessageFocusTarget.getState().target!, true)
    await expect(stayed).resolves.toEqual({ focused: true, scrolledToMessage: true })
  })

  it('accepts twin-row workspace and bot-group room activations when focus stays on the opened tab', async () => {
    mocks.activateAiVaultStructuredSession.mockImplementationOnce(async () => {
      setActiveChatTab('folder:twin-shared', 'tab-twin', 'sess-twin')
      return true
    })
    const twinPending = focusAgentChat({
      worktreeId: 'folder:primary',
      sessionId: 'sess-twin',
      tabId: 'agent-session:sess-twin',
      messageId: 'msg-twin'
    })
    await vi.waitFor(() =>
      expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-twin')
    )
    settleAgentChatMessageFocus(useAgentChatMessageFocusTarget.getState().target!, true)
    await expect(twinPending).resolves.toEqual({ focused: true, scrolledToMessage: true })

    mocks.activateAiVaultStructuredSession.mockImplementationOnce(async () => {
      setActiveChatTab('folder:bot-group-ws', 'room-tab-1', 'room-42', 'terminal', 'room')
      return true
    })
    const roomPending = focusAgentChat({
      worktreeId: 'folder:member-ws',
      sessionId: 'bot-group-member:sess-room',
      tabId: 'agent-session:bot-group-member:sess-room',
      messageId: 'msg-room'
    })
    await vi.waitFor(() =>
      expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-room')
    )
    settleAgentChatMessageFocus(useAgentChatMessageFocusTarget.getState().target!, true)
    await expect(roomPending).resolves.toEqual({ focused: true, scrolledToMessage: true })
  })

  it('aborts a slow closed-session open on timeoutMs and bounds message scroll to remaining budget', async () => {
    vi.useFakeTimers()
    let capturedSignal: AbortSignal | undefined
    mocks.activateAiVaultStructuredSession.mockImplementationOnce(
      (_session: unknown, options?: { deps?: { signal?: AbortSignal } }) => {
        capturedSignal = options?.deps?.signal
        return new Promise<boolean>(() => {})
      }
    )

    const timedOut = focusAgentChat({
      worktreeId: 'wt-closed',
      sessionId: 'sess-closed',
      tabId: 'agent-session:sess-closed',
      messageId: 'msg-1',
      timeoutMs: 1_500
    })
    expect(capturedSignal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(capturedSignal?.aborted).toBe(true)
    await expect(timedOut).resolves.toEqual({ focused: false, scrolledToMessage: false })
    expect(useAgentChatMessageFocusTarget.getState().target).toBeNull()

    const delayedOpen = Promise.withResolvers<boolean>()
    mocks.activateAiVaultStructuredSession.mockImplementationOnce(() => delayedOpen.promise)
    const remainingBudget = focusAgentChat({
      worktreeId: 'wt-closed',
      sessionId: 'sess-closed-2',
      tabId: 'agent-session:sess-closed-2',
      messageId: 'msg-2',
      timeoutMs: 1_500
    })
    await vi.advanceTimersByTimeAsync(1_000)
    setActiveChatTab('wt-closed', 'tab-restored', 'sess-closed-2')
    delayedOpen.resolve(true)
    await vi.waitFor(() =>
      expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-2')
    )
    await vi.advanceTimersByTimeAsync(500)
    await expect(remainingBudget).resolves.toEqual({ focused: true, scrolledToMessage: false })
  })

  it('preserves the same-workspace tab-pick fence alongside timeout abort during closed-session opens', async () => {
    vi.useFakeTimers()
    setActiveChatTab('wt-closed', 'tab-home', 'sess-home')
    const inFlight = Promise.withResolvers<void>()
    let receivedDepsCurrent: (() => boolean) | undefined
    let fenceStillWanted: boolean | undefined
    let timeoutCurrent: boolean | undefined

    mocks.activateAiVaultStructuredSession.mockImplementationOnce(async (session, options) => {
      receivedDepsCurrent = options?.deps?.current
      const fenced = withChatOpenPickFence(options?.deps ?? {}, {
        kind: 'history',
        structuredSession: session.structuredSession
      })
      try {
        await inFlight.promise
        fenceStillWanted = fenced.deps.current?.()
        timeoutCurrent = options?.current?.()
        return options?.current?.() !== false && fenced.deps.current?.() !== false
      } finally {
        fenced.stop()
      }
    })

    const pending = focusAgentChat({
      worktreeId: 'wt-closed',
      sessionId: 'sess-closed-pick',
      tabId: 'agent-session:sess-closed-pick',
      messageId: 'msg-pick',
      timeoutMs: 2_000
    })

    // User switches to another tab in the same workspace while the closed chat is opening.
    setActiveChatTab('wt-closed', 'tab-other', 'sess-other')
    inFlight.resolve()

    await expect(pending).resolves.toEqual({ focused: false, scrolledToMessage: false })
    expect(receivedDepsCurrent).toBeUndefined()
    expect(timeoutCurrent).toBe(true)
    expect(fenceStillWanted).toBe(false)
    expect(mocks.state.groupsByWorktree['wt-closed']?.[0]?.activeTabId).toBe('tab-other')
    expect(useAgentChatMessageFocusTarget.getState().target).toBeNull()
  })
})
