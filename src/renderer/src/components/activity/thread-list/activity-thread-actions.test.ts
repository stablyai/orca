import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'

const mocks = vi.hoisted(() => ({
  state: { settings: null, tabsByWorktree: {}, setActiveTabType: vi.fn() },
  revealWorkspace: vi.fn(() => true),
  activateChatTab: vi.fn(() => false),
  openChat: vi.fn(async () => true),
  focusPane: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.revealWorkspace
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: mocks.activateChatTab
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.openChat
}))
vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: mocks.focusPane
}))
vi.mock('@/lib/workspace/activation/worktree-jump-navigation', () => ({
  jumpToWorktreeFromSidebar: vi.fn()
}))
vi.mock('@/components/floating-terminal/workspace/floating-workspace-panel-reveal', () => ({
  revealFloatingWorkspacePanel: vi.fn()
}))

import { createActivityThreadActions } from './activity-thread-actions'

const WORKSPACE = 'folder:bot-home'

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

describe('selectThread', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('opens a chat that has no tab in its workspace', () => {
    selectThread(thread(chatPaneKey('chat-1'), 'structured-agent-session-chat-1'))

    expect(mocks.openChat).toHaveBeenCalledWith(
      expect.objectContaining({
        structuredSession: { workspaceId: WORKSPACE, sessionId: 'chat-1' }
      })
    )
  })

  it('opens nothing for a terminal pane whose tab is gone', () => {
    selectThread(thread('tab-gone:leaf-1', 'tab-gone'))

    expect(mocks.revealWorkspace).toHaveBeenCalled()
    expect(mocks.openChat).not.toHaveBeenCalled()
    expect(mocks.focusPane).not.toHaveBeenCalled()
  })
})
