// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { useAppStore } from '@/store'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'

// The chat open asks the chat's host; everything before it runs for real against the store.
const openChat = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: openChat
}))

import { createActivityThreadActions } from './activity-thread-actions'

const HOME: FolderWorkspace = {
  id: 'fw-bot-home',
  name: 'Bot home',
  folderPath: '/bots/home',
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  projectGroupId: 'bots',
  sortOrder: 0,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}
const WORKSPACE = folderWorkspaceKey(HOME.id)

function thread(paneKey: string, tabId: string): AgentPaneThread {
  return {
    paneKey,
    paneTitle: 'Agent',
    worktree: makeWorktree({ id: WORKSPACE, repoId: 'folder' }),
    repo: null,
    tab: makeTab({ id: tabId, worktreeId: WORKSPACE }),
    agentType: 'codex',
    currentAgentState: 'waiting',
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1,
    latestEvent: null,
    events: [],
    unread: true
  }
}

function selectThread(target: AgentPaneThread): void {
  createActivityThreadActions({
    getMarkAllReadThreads: () => [],
    acknowledgeAgents: vi.fn(),
    unacknowledgeAgents: vi.fn()
  }).selectThread(target)
}

const initial = useAppStore.getState()

describe('selectThread', () => {
  beforeEach(() => {
    openChat.mockClear()
    useAppStore.setState({ folderWorkspaces: [HOME] })
  })
  afterEach(() => {
    useAppStore.setState({
      folderWorkspaces: initial.folderWorkspaces,
      tabsByWorktree: initial.tabsByWorktree,
      activeWorktreeId: initial.activeWorktreeId,
      activeWorkspaceKey: initial.activeWorkspaceKey
    })
  })

  it('opens a chat with no tab, without seeding a terminal in its empty workspace', async () => {
    selectThread(thread(chatPaneKey('chat-1'), 'structured-agent-session-chat-1'))

    expect(useAppStore.getState().activeWorktreeId).toBe(WORKSPACE)
    expect(useAppStore.getState().tabsByWorktree[WORKSPACE] ?? []).toEqual([])
    await vi.waitFor(() =>
      expect(openChat).toHaveBeenCalledWith(
        expect.objectContaining({
          structuredSession: { workspaceId: WORKSPACE, sessionId: 'chat-1' }
        })
      )
    )
  })

  it('opens nothing for a terminal pane whose tab is gone', () => {
    selectThread(thread('tab-gone:leaf-1', 'tab-gone'))

    expect(useAppStore.getState().activeWorktreeId).toBe(WORKSPACE)
    expect(openChat).not.toHaveBeenCalled()
  })

  it('retires a chat still opening from an earlier row', () => {
    selectThread(thread('tab-gone:leaf-1', 'tab-gone'))
    const earlier = watchChatOpenIntent()

    selectThread(thread('tab-gone:leaf-1', 'tab-gone'))

    expect(earlier.moved()).toBe(true)
    earlier.stop()
  })
})
