import { describe, expect, test } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsResult
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { formatWorktreePs } from './worktree-ps-format'

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0)

function makeResult(agent: RuntimeWorktreeAgentRow): RuntimeWorktreePsResult {
  return {
    worktrees: [
      {
        worktreeId: 'wt1',
        repoId: 'r1',
        repo: 'acme/widget',
        path: '/tmp/wt1',
        branch: 'main',
        isArchived: false,
        isMainWorktree: false,
        hasHostSidebarActivity: false,
        parentWorktreeId: null,
        childWorktreeIds: [],
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        linkedGitLabMR: null,
        linkedGitLabIssue: null,
        comment: '',
        isPinned: false,
        isActive: false,
        unread: false,
        liveTerminalCount: 0,
        hasAttachedPty: false,
        lastOutputAt: null,
        preview: '',
        status: 'inactive',
        workspaceStatus: 'inactive',
        sortOrder: 0,
        displayName: 'wt1',
        agents: [agent]
      }
    ],
    totalCount: 1,
    truncated: false
  }
}

describe('formatWorktreePs', () => {
  test('a stale waiting agent line is qualified as unverified', () => {
    const output = formatWorktreePs(
      makeResult({
        paneKey: 'p1',
        parentPaneKey: null,
        state: 'waiting',
        agentType: 'codex',
        prompt: 'fix the flake',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: NOW - 3_600_000,
        updatedAt: NOW - 3_600_000
      }),
      NOW
    )

    expect(output).toContain('last reported waiting for an answer, current state unverified')
  })

  test('a structured-host-owned wait stays worded as a live question', () => {
    const output = formatWorktreePs(
      makeResult({
        paneKey: 'p1',
        parentPaneKey: null,
        state: 'waiting',
        agentType: 'codex',
        prompt: 'fix the flake',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: NOW - 3_600_000,
        updatedAt: NOW - 60_000,
        structuredHostOwned: true
      }),
      NOW
    )

    expect(output).toContain('waiting for an answer')
    expect(output).not.toContain('current state unverified')
  })

  test('a fresh evidence-backed wait stays worded as a live question', () => {
    const output = formatWorktreePs(
      makeResult({
        paneKey: 'p1',
        parentPaneKey: null,
        state: 'waiting',
        agentType: 'codex',
        prompt: 'fix the flake',
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: NOW - 60_000,
        updatedAt: NOW - 60_000
      }),
      NOW
    )

    expect(output).toContain('waiting for an answer')
    expect(output).not.toContain('current state unverified')
  })
})
