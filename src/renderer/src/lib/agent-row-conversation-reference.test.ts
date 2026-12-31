import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import {
  agentRowConversationReference,
  canReferenceAgentRow
} from './agent-row-conversation-reference'

function terminalTabFixture(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function agentSessionTabFixture(id: string, worktreeId: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    entityId: id,
    contentType: 'agent-session',
    worktreeId,
    groupId: 'group',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...overrides
  }
}

const original = useAppStore.getState()
afterEach(() => useAppStore.setState(original, true))

function stoppedRow(): DashboardAgentRow {
  return {
    paneKey: 'chat-tab:leaf',
    tab: terminalTabFixture('chat-tab', 'folder:board'),
    agentType: 'claude',
    rowSource: 'live',
    state: 'done',
    startedAt: 100,
    entry: {
      paneKey: 'chat-tab:leaf',
      state: 'done',
      prompt: 'Board layout',
      updatedAt: 200,
      stateStartedAt: 200,
      stateHistory: []
    }
  }
}

it('allows a stopped structured chat without live ownership or provider metadata to be referenced', () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'folder:board': [
        agentSessionTabFixture('chat-tab', 'folder:board', {
          entityId: 'claude_old',
          agentSessionAgent: 'claude',
          executionHostId: 'local'
        })
      ]
    }
  })
  const row = stoppedRow()
  expect(canReferenceAgentRow(row)).toBe(true)
  expect(agentRowConversationReference(row)).toEqual({
    source: { kind: 'structured', sessionId: 'claude_old', workspaceId: 'folder:board' },
    executionHostId: 'local',
    title: 'Board layout'
  })
})

it('does not infer a conversation from a title or let a subagent reference its parent', () => {
  useAppStore.setState({ unifiedTabsByWorktree: {} })
  expect(canReferenceAgentRow(stoppedRow())).toBe(false)
  const child = { ...stoppedRow(), rowSource: 'subagent' as const }
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'folder:board': [
        agentSessionTabFixture('chat-tab', 'folder:board', { executionHostId: 'local' })
      ]
    }
  })
  expect(canReferenceAgentRow(child)).toBe(false)
  expect(agentRowConversationReference(child)).toBeNull()
})

it('keeps the recorded host for a finished remote tab without requiring a running agent', () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'folder:board': [
        agentSessionTabFixture('chat-tab', 'folder:board', {
          entityId: 'claude_remote_tab',
          executionHostId: 'runtime:board'
        })
      ]
    }
  })
  expect(agentRowConversationReference(stoppedRow())).toMatchObject({
    source: { kind: 'structured', sessionId: 'claude_remote_tab' },
    executionHostId: 'runtime:board'
  })
})

it('preserves a renamed conversation title when supplied and fails closed on unresolved twin transcript rows', () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'folder:board': [
        agentSessionTabFixture('chat-tab', 'folder:board', {
          entityId: 'claude_renamed',
          executionHostId: 'local'
        })
      ]
    }
  })
  expect(agentRowConversationReference(stoppedRow(), 'Renamed title')).toMatchObject({
    title: 'Renamed title'
  })

  // Unresolved twin: same worktreeId published by two different runtime environments.
  useAppStore.setState({
    unifiedTabsByWorktree: {},
    detectedWorktreesByRepo: {
      repo1: {
        repoId: 'repo1',
        authoritative: true,
        source: 'git',
        worktrees: [
          {
            id: 'wt-twin',
            repoId: 'repo1',
            path: '/repo/wt-twin',
            head: 'main',
            branch: 'main',
            isBare: false,
            isMainWorktree: false,
            displayName: 'wt-twin',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            ownership: 'orca-managed',
            selectedCheckout: false,
            visible: true,
            hostId: 'runtime:host-a',
            runtimeOwnerEnvironmentId: 'host-a'
          },
          {
            id: 'wt-twin',
            repoId: 'repo1',
            path: '/repo/wt-twin',
            head: 'main',
            branch: 'main',
            isBare: false,
            isMainWorktree: false,
            displayName: 'wt-twin',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            ownership: 'orca-managed',
            selectedCheckout: false,
            visible: true,
            hostId: 'runtime:host-b',
            runtimeOwnerEnvironmentId: 'host-b'
          }
        ]
      }
    }
  })
  const twinRow: DashboardAgentRow = {
    ...stoppedRow(),
    tab: terminalTabFixture('term-tab', 'wt-twin'),
    entry: {
      ...stoppedRow().entry,
      providerSession: { id: 'provider-twin-1', key: 'session_id' }
    }
  }
  expect(agentRowConversationReference(twinRow)).toBeNull()
})
