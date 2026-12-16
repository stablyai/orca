import { describe, expect, it } from 'vitest'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { selectFloatingWorkspaceHasUnread } from './floating-workspace-unread-selector'

describe('selectFloatingWorkspaceHasUnread', () => {
  it('returns true for a live floating agent-session completion with or without terminal tabs, then flips false when cleared', () => {
    const chatTab = makeStructuredChatTab({
      id: 'agent-chat-tab-v1-floating',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      entityId: 'floating-chat-1'
    })
    const terminalTab = makeTab({
      id: 'floating-term-1',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID
    })
    const completions = { [chatPaneKey('floating-chat-1')]: 'agent-completion' as const }

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: {},
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [chatTab] },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: completions
      })
    ).toBe(true)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [terminalTab] },
        unifiedTabsByWorktree: {
          [FLOATING_TERMINAL_WORKTREE_ID]: [
            makeUnifiedTab({
              id: terminalTab.id,
              entityId: terminalTab.id,
              groupId: 'g',
              worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
              contentType: 'terminal'
            }),
            chatTab
          ]
        },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: completions
      })
    ).toBe(true)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [terminalTab] },
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [chatTab] },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: {}
      })
    ).toBe(false)
  })

  it('ignores closed, non-floating, and superseded/rebound agent-session completions', () => {
    const completions = { [chatPaneKey('session-old')]: 'agent-completion' as const }

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: {},
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [] },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: completions
      })
    ).toBe(false)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: {},
        unifiedTabsByWorktree: {
          'wt-other': [
            makeStructuredChatTab({
              id: 'agent-chat-tab-v1-other',
              worktreeId: 'wt-other',
              entityId: 'session-old'
            })
          ]
        },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: completions
      })
    ).toBe(false)

    const reboundTab = makeStructuredChatTab({
      id: structuredAgentSessionTabId('session-old'),
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      entityId: 'session-new'
    })
    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: {},
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [reboundTab] },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: completions
      })
    ).toBe(false)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: {},
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [reboundTab] },
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: {
          [chatPaneKey('session-new')]: 'agent-completion'
        }
      })
    ).toBe(true)
  })

  it('continues detecting floating terminal bells and terminal completions', () => {
    const terminalTab = makeTab({
      id: 'floating-term-bell',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID
    })

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [terminalTab] },
        unifiedTabsByWorktree: {},
        unreadTerminalTabs: { [terminalTab.id]: 'terminal-bell' },
        unreadAgentCompletionPanes: {}
      })
    ).toBe(true)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [terminalTab] },
        unifiedTabsByWorktree: {},
        unreadTerminalTabs: {},
        unreadAgentCompletionPanes: { [`${terminalTab.id}:leaf-1`]: 'agent-completion' }
      })
    ).toBe(true)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [] },
        unifiedTabsByWorktree: {},
        unreadTerminalTabs: { [terminalTab.id]: 'terminal-bell' },
        unreadAgentCompletionPanes: { [`${terminalTab.id}:leaf-1`]: 'agent-completion' }
      })
    ).toBe(false)
  })

  it('invalidates the reference cache when unifiedTabsByWorktree changes while tabsByWorktree is unchanged', () => {
    const tabsByWorktree = {}
    const unreadTerminalTabs = {}
    const unreadAgentCompletionPanes = {
      [chatPaneKey('session-cache')]: 'agent-completion' as const
    }
    const chatTab = makeStructuredChatTab({
      id: 'agent-chat-tab-v1-cache',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      entityId: 'session-cache'
    })

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree,
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [] },
        unreadTerminalTabs,
        unreadAgentCompletionPanes
      })
    ).toBe(false)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree,
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [chatTab] },
        unreadTerminalTabs,
        unreadAgentCompletionPanes
      })
    ).toBe(true)

    expect(
      selectFloatingWorkspaceHasUnread({
        tabsByWorktree,
        unifiedTabsByWorktree: {
          [FLOATING_TERMINAL_WORKTREE_ID]: [{ ...chatTab, entityId: 'session-rebound' }]
        },
        unreadTerminalTabs,
        unreadAgentCompletionPanes
      })
    ).toBe(false)
  })
})
