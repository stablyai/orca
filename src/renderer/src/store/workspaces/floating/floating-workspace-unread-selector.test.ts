import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { makeStructuredChatTab } from '../../slices/tabs/tab-group.test-fixture'
import { makeTab } from '../../terminals/testing/terminal-tab.test-fixture'
import { selectFloatingWorkspaceHasUnread } from './floating-workspace-unread-selector'

describe('selectFloatingWorkspaceHasUnread', () => {
  it('lights floating attention for a Native Chat completion while the floating panel has no terminal tabs', () => {
    const sessionId = 'chat-floating-1'
    const state = {
      tabsByWorktree: {},
      unifiedTabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          makeStructuredChatTab({
            id: 'agent-chat-tab-v1-floating',
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
            entityId: sessionId
          })
        ]
      },
      unreadTerminalTabs: {},
      unreadAgentCompletionPanes: { [chatPaneKey(sessionId)]: true as const }
    }

    expect(selectFloatingWorkspaceHasUnread(state)).toBe(true)
  })

  it('keeps terminal-tab bells lighting floating attention', () => {
    const state = {
      tabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          makeTab({ id: 'term-1', worktreeId: FLOATING_TERMINAL_WORKTREE_ID })
        ]
      },
      unifiedTabsByWorktree: {},
      unreadTerminalTabs: { 'term-1': true as const },
      unreadAgentCompletionPanes: {}
    }

    expect(selectFloatingWorkspaceHasUnread(state)).toBe(true)
  })

  it('ignores a completion from a session the floating chat tab no longer shows', () => {
    const state = {
      tabsByWorktree: {},
      unifiedTabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          makeStructuredChatTab({
            id: 'agent-chat-tab-v1-floating',
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
            entityId: 'new-session'
          })
        ]
      },
      unreadTerminalTabs: {},
      unreadAgentCompletionPanes: { [chatPaneKey('old-session')]: true as const }
    }

    expect(selectFloatingWorkspaceHasUnread(state)).toBe(false)
  })
})
