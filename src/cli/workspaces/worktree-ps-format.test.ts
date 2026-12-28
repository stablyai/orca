import { describe, expect, it } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { agentRowStateWords, formatWorktreePs } from './worktree-ps-format'

const FIXED_NOW = Date.parse('2026-01-01T12:00:00.000Z')

function makeAgent(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-1:leaf-1',
    address: 'term_1',
    parentPaneKey: null,
    state: 'done',
    agentType: 'codex',
    prompt: 'Implement guard',
    taskTitle: 'Implement guard',
    displayName: 'Worker 1',
    lastAssistantMessage: 'Finished and verified.',
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: FIXED_NOW - 5_000,
    updatedAt: FIXED_NOW - 1_000,
    ...overrides
  }
}

function makeRow(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  return {
    workspaceKind: 'git',
    worktreeId: 'repo-1::/ws/wt-1',
    repoId: 'repo-1',
    hostId: 'local',
    repo: 'orca',
    path: '/ws/wt-1',
    branch: 'feat/wt-1',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'wt-1',
    workspaceStatus: 'in_progress',
    sortOrder: 0,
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
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: '',
    status: 'active',
    agents: [],
    ...overrides
  }
}

describe('worktree ps formatting for completed vs parked worktrees', () => {
  it('renders completed worker rows distinctly from idle/parked rows while keeping legacy fields intact', () => {
    const completedAgent = makeAgent({ state: 'done', dispatchStatus: 'completed' })
    const idleAgent = makeAgent({ state: 'done', dispatchStatus: undefined })

    expect(agentRowStateWords(completedAgent)).toBe('completed')
    expect(agentRowStateWords(idleAgent)).toBe('idle')
    expect(
      agentRowStateWords(makeAgent({ state: 'done', address: undefined, hasLivePty: true }))
    ).toBe('open, no handle yet')

    const completedRow = makeRow({
      displayName: 'wt-completed',
      worktreeId: 'repo-1::/ws/wt-completed',
      path: '/ws/wt-completed',
      agents: [completedAgent],
      workState: 'completed',
      completionReason: 'worker_done'
    })
    const parkedRow = makeRow({
      displayName: 'wt-parked',
      worktreeId: 'repo-1::/ws/wt-parked',
      path: '/ws/wt-parked',
      agents: [idleAgent],
      workState: 'parked'
    })

    const output = formatWorktreePs(
      {
        worktrees: [completedRow, parkedRow],
        totalCount: 2,
        truncated: false,
        hostScope: {
          hostIds: ['local'],
          omittedHostIds: []
        }
      },
      FIXED_NOW
    )

    expect(output).toContain('agent codex completed')
    expect(output).toContain('work:completed (worker_done)')
    expect(output).toContain('agent codex idle')
    expect(output).toContain('work:parked')
  })
})
