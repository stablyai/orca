import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'

const WORKTREE_ID = 'repo-1::/work/probe'
const ENTRY_STARTED_AT = 1_700_000_000_000

function psSummary(): RuntimeWorktreePsSummary {
  return {
    worktreeId: WORKTREE_ID,
    repoId: 'repo-1',
    repo: 'orca',
    path: '/work/probe',
    branch: 'refs/heads/feat/agent-rows',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'probe',
    workspaceStatus: 'todo',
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
    agents: []
  }
}

function agentSource(
  paneKey: string,
  overrides: Partial<RuntimeWorktreeAgentSource> = {}
): RuntimeWorktreeAgentSource {
  const status: AgentStatusIpcPayload = {
    paneKey,
    connectionId: null,
    receivedAt: ENTRY_STARTED_AT,
    stateStartedAt: ENTRY_STARTED_AT,
    state: 'done',
    prompt: '',
    agentType: 'claude'
  }
  return {
    paneKey,
    status,
    connectionId: null,
    state: 'done',
    agentType: 'claude',
    prompt: '',
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: ENTRY_STARTED_AT,
    updatedAt: ENTRY_STARTED_AT,
    worktreeId: WORKTREE_ID,
    ...overrides
  }
}

it('classifies each row from orchestration metadata and sends dispatch identity only when matched', () => {
  const summary = psSummary()
  const sources = [
    agentSource('tab:worker', {
      terminalHandle: 'term_worker',
      prompt: 'first line of a truncated prompt',
      stateStartedAt: ENTRY_STARTED_AT + 5
    }),
    agentSource('tab:reviewer', {
      terminalHandle: 'term_reviewer',
      stateStartedAt: ENTRY_STARTED_AT + 4
    }),
    agentSource('tab:chat', {
      structuredHost: 'owned',
      stateStartedAt: ENTRY_STARTED_AT + 3
    }),
    agentSource('tab:structured-worker', {
      structuredHost: 'owned',
      stateStartedAt: ENTRY_STARTED_AT + 2
    }),
    agentSource('tab:terminal', {
      terminalHandle: 'term_plain',
      stateStartedAt: ENTRY_STARTED_AT + 1
    })
  ]
  attachRuntimeWorktreeAgentRows({
    summaries: new Map([[runtimeWorktreePsRowKey(summary), summary]]),
    rowSources: new Map(sources.map((source) => [source.paneKey, source])),
    terminalTitleEvidenceByRow: new Map(),
    orchestrationByPaneKey: {
      'tab:worker': {
        dispatchId: 'dispatch_worker',
        taskTitle: 'Fix the login redirect loop',
        displayName: 'Login redirect'
      },
      'tab:reviewer': {
        kind: 'reviewer',
        dispatchId: 'dispatch_reviewer',
        taskTitle: 'Review the login redirect fix'
      },
      'tab:structured-worker': {
        dispatchId: 'dispatch_structured',
        taskTitle: 'Ship the structured worker'
      }
    },
    getSummary: (worktreeId) => (worktreeId === WORKTREE_ID ? summary : null)
  })

  const rows = new Map(summary.agents.map((row) => [row.paneKey, row]))
  expect(rows.get('tab:worker')).toMatchObject({
    kind: 'worker',
    dispatchId: 'dispatch_worker',
    taskTitle: 'Fix the login redirect loop',
    prompt: 'first line of a truncated prompt'
  })
  expect(rows.get('tab:reviewer')).toMatchObject({
    kind: 'reviewer',
    dispatchId: 'dispatch_reviewer',
    taskTitle: 'Review the login redirect fix'
  })
  expect(rows.get('tab:chat')).toMatchObject({ kind: 'chat', taskTitle: null })
  expect(rows.get('tab:chat')).not.toHaveProperty('dispatchId')
  expect(rows.get('tab:structured-worker')).toMatchObject({
    kind: 'worker',
    dispatchId: 'dispatch_structured',
    taskTitle: 'Ship the structured worker'
  })
  expect(rows.get('tab:terminal')).toMatchObject({ kind: 'worker', taskTitle: null })
  expect(rows.get('tab:terminal')).not.toHaveProperty('dispatchId')
  expect(summary.agents).toHaveLength(5)
})
