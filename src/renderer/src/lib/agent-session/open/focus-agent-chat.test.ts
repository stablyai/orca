// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { useAgentChatMessageFocusTarget } from './agent-chat-message-focus-target'

const mocks = vi.hoisted(() => {
  const state: {
    unifiedTabsByWorktree: Record<string, readonly unknown[]>
    worktreesByRepo: Record<string, readonly unknown[]>
  } = {
    unifiedTabsByWorktree: {},
    worktreesByRepo: {}
  }
  return {
    activateAndRevealWorkspace: vi.fn(() => true),
    activateStructuredAgentSessionTab: vi.fn(() => true),
    activateAiVaultStructuredSession: vi.fn(async () => true),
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
import { focusAgentChat } from './focus-agent-chat'

afterEach(() => {
  mocks.activateAndRevealWorkspace.mockReset().mockReturnValue(true)
  mocks.activateStructuredAgentSessionTab.mockReset().mockReturnValue(true)
  mocks.activateAiVaultStructuredSession.mockReset().mockResolvedValue(true)
  mocks.state.unifiedTabsByWorktree = {}
  useAgentChatMessageFocusTarget.setState({ target: null })
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
})

describe('focusAgentChat', () => {
  it('delegates to the tab owner window instead of reporting focused: true or dropping messageId', async () => {
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'wt-1')
    mocks.state.unifiedTabsByWorktree = {
      'wt-1': [{ id: 'agent-chat-tab-v1-99', contentType: 'agent-session', entityId: 'sess-1' }]
    }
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
})
