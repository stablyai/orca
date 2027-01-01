import { afterEach, expect, it, vi } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const AT = 1_700_000_000_000

function agent(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-1:agent',
    parentPaneKey: null,
    state: 'done',
    agentType: 'claude',
    prompt: 'truncated prompt text',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: AT,
    updatedAt: AT,
    ...overrides
  }
}

function row(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  return {
    workspaceKind: 'git',
    worktreeId: 'repo-1::/work/new',
    repoId: 'repo-1',
    repo: 'orca',
    path: '/work/new',
    branch: 'refs/heads/feat/json',
    displayName: '',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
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
    lastOutputAt: null,
    preview: '',
    status: 'active',
    agents: [],
    ...overrides
  }
}

async function runPsJson(worktrees: RuntimeWorktreePsSummary[]) {
  for (const key of [
    'ORCA_TERMINAL_HANDLE',
    'ORCA_PANE_KEY',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_ENVIRONMENT',
    'ORCA_PAIRING_CODE',
    'ORCA_REMOTE_PAIRING',
    'ORCA_RUNTIME_SOURCE_ID',
    'ORCA_RUNTIME_SOURCE_INCARNATION',
    'ORCA_RUNTIME_SOURCE_PROFILE_PATH'
  ]) {
    vi.stubEnv(key, '')
  }
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
    if (method !== 'worktree.ps') {
      throw new Error(`unexpected ${method}`)
    }
    return {
      id: 'call',
      ok: true,
      result: {
        worktrees,
        totalCount: worktrees.length,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      },
      _meta: { runtimeId: 'host' }
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await runCliMain(['worktree', 'ps', '--json'], process.cwd())
  expect(process.exitCode).toBeUndefined()
  return log.mock.calls.map((call) => call.join(' ')).join('\n')
}

it('returns agent schema fields, legacy rows and normalized branches in --json output', async () => {
  const missingBranch = row({ worktreeId: 'repo-1::/work/missing', displayName: 'no branch' })
  Reflect.deleteProperty(missingBranch, 'branch')
  const worktrees = [
    row({
      agents: [
        agent({
          paneKey: 'tab-1:worker',
          kind: 'worker',
          dispatchId: 'dispatch_9',
          taskTitle: 'Ship the schema fields'
        }),
        agent({
          paneKey: 'tab-1:reviewer',
          kind: 'reviewer',
          dispatchId: 'dispatch_review',
          taskTitle: 'Review the schema changes'
        }),
        agent({ paneKey: 'tab-1:chat', kind: 'chat', taskTitle: null })
      ]
    }),
    row({
      worktreeId: 'repo-1::/work/legacy',
      branch: 'refs/heads/feat/legacy',
      agents: [agent({ taskTitle: 'Legacy host task title' })]
    }),
    row({ worktreeId: 'repo-1::/work/plain', branch: 'main' }),
    row({ worktreeId: 'repo-1::/work/tag', branch: 'refs/tags/v1.0.0' }),
    row({ worktreeId: 'repo-1::/work/remote', branch: 'refs/remotes/origin/main' }),
    row({ worktreeId: 'repo-1::/work/empty-ref', branch: 'refs/heads/' }),
    row({ worktreeId: 'repo-1::/work/detached', branch: '', detachedHead: true }),
    missingBranch
  ]

  const { worktrees: got } = JSON.parse(await runPsJson(worktrees)).result
  expect(got[0]?.branch).toBe('feat/json')
  expect(got[0]?.agents[0]).toMatchObject({
    kind: 'worker',
    dispatchId: 'dispatch_9',
    taskTitle: 'Ship the schema fields'
  })
  expect(got[0]?.agents[1]).toMatchObject({
    kind: 'reviewer',
    dispatchId: 'dispatch_review',
    taskTitle: 'Review the schema changes'
  })
  expect(got[0]?.agents[2]).toMatchObject({ kind: 'chat', taskTitle: null })
  expect(got[0]?.agents[2]).not.toHaveProperty('dispatchId')

  expect(got[1]?.branch).toBe('feat/legacy')
  expect(got[1]?.agents[0]?.taskTitle).toBe('Legacy host task title')
  expect(got[1]?.agents[0]).not.toHaveProperty('kind')
  expect(got[1]?.agents[0]).not.toHaveProperty('dispatchId')

  expect(got[2]?.branch).toBe('main')
  expect(got[3]?.branch).toBe('refs/tags/v1.0.0')
  expect(got[4]?.branch).toBe('refs/remotes/origin/main')
  expect(got[5]?.branch).toBe('')
  expect(got[6]?.branch).toBe('')
  expect(got[7]).not.toHaveProperty('branch')
})
