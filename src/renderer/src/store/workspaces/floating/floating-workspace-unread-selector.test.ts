import { describe, expect, it } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { StoredAgentAttentionUnread } from '@/attention/agent-attention-contract'
import { selectFloatingWorkspaceHasUnread } from './floating-workspace-unread-selector'

const terminalTab = (id: string): TerminalTab => ({
  id,
  ptyId: null,
  worktreeId: 'global-floating-terminal',
  title: id,
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

const chatTab = (id: string, entityId: string): Tab => ({
  id,
  entityId,
  groupId: 'g1',
  worktreeId: 'global-floating-terminal',
  contentType: 'agent-session',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

function state(
  tabs: TerminalTab[],
  chats: Tab[],
  completions: Record<string, StoredAgentAttentionUnread> = {},
  unreadTerminals: Record<string, StoredAgentAttentionUnread> = {}
) {
  return {
    tabsByWorktree: { 'global-floating-terminal': tabs },
    unifiedTabsByWorktree: { 'global-floating-terminal': chats },
    unreadTerminalTabs: unreadTerminals,
    unreadAgentCompletionPanes: completions
  }
}

const completionFor = (sessionId: string): Record<string, StoredAgentAttentionUnread> => ({
  [chatPaneKey(sessionId)]: true
})

describe('selectFloatingWorkspaceHasUnread', () => {
  it('lights on a chat completion when the floating workspace holds agent-session tabs only', () => {
    const s = state([], [chatTab('chat-tab', 'session-1')], completionFor('session-1'))
    expect(selectFloatingWorkspaceHasUnread(s)).toBe(true)
  })

  it('stays dark when the completing session has no live floating chat, or floating has no tabs', () => {
    const rebound = state([], [chatTab('chat-tab', 'session-1')], completionFor('session-2'))
    expect(selectFloatingWorkspaceHasUnread(rebound)).toBe(false)
    const noTabs = state([], [], completionFor('session-1'))
    expect(selectFloatingWorkspaceHasUnread(noTabs)).toBe(false)
  })

  it('re-evaluates when floating tabs churn while a completion is unread', () => {
    const completions = completionFor('session-1')
    expect(
      selectFloatingWorkspaceHasUnread(state([], [chatTab('chat-tab', 'session-1')], completions))
    ).toBe(true)
    expect(
      selectFloatingWorkspaceHasUnread(
        state([terminalTab('term-1')], [chatTab('chat-tab', 'session-1')], completions)
      )
    ).toBe(true)
  })

  it('still follows terminal-tab unreads, clearing once read', () => {
    const unread = state([terminalTab('term-1')], [], {}, { 'term-1': true })
    expect(selectFloatingWorkspaceHasUnread(unread)).toBe(true)
    expect(selectFloatingWorkspaceHasUnread(state([terminalTab('term-1')], []))).toBe(false)
  })
})
