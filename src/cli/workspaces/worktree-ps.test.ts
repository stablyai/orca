import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const NEW_HOST_ROW = {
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
  agents: [
    {
      paneKey: 'tab-1:worker',
      parentPaneKey: null,
      state: 'done',
      agentType: 'claude',
      prompt: 'truncated prompt text',
      taskTitle: 'Ship the schema fields',
      displayName: null,
      lastAssistantMessage: 'ready',
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      kind: 'worker',
      dispatchId: 'dispatch_9'
    }
  ]
}

const LEGACY_HOST_ROW = {
  worktreeId: 'repo-1::/work/legacy',
  repoId: 'repo-1',
  repo: 'orca',
  path: '/work/legacy',
  branch: 'refs/heads/feat/legacy',
  displayName: '',
  isArchived: false,
  isMainWorktree: false,
  parentWorktreeId: null,
  childWorktreeIds: [],
  linkedIssue: null,
  linkedPR: {
    number: 123,
    state: 'open'
  },
  status: 'active',
  agents: [
    {
      paneKey: 'tab-1:legacy',
      parentPaneKey: null,
      state: 'done',
      agentType: 'claude',
      prompt: 'legacy prompt text',
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    }
  ]
}

async function runPs(argv: string[]): Promise<string> {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_ID', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_INCARNATION', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_PROFILE_PATH', '')
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
    if (method !== 'worktree.ps') {
      throw new Error(`unexpected ${method}`)
    }
    return {
      id: 'call',
      ok: true,
      result: {
        worktrees: [NEW_HOST_ROW, LEGACY_HOST_ROW],
        totalCount: 2,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      },
      _meta: { runtimeId: 'host' }
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await runCliMain(argv, process.cwd())
  expect(process.exitCode).toBeUndefined()
  return log.mock.calls.map((call) => call.join(' ')).join('\n')
}

it('returns new agent schema fields and shortens branches in --json output', async () => {
  const { worktrees } = JSON.parse(await runPs(['worktree', 'ps', '--json'])).result
  expect(worktrees[0].branch).toBe('feat/json')
  expect(worktrees[0].agents[0]).toMatchObject({
    kind: 'worker',
    dispatchId: 'dispatch_9',
    taskTitle: 'Ship the schema fields'
  })

  expect(worktrees[1].branch).toBe('feat/legacy')
  expect(worktrees[1].agents[0]).not.toHaveProperty('kind')
  expect(worktrees[1].agents[0]).not.toHaveProperty('dispatchId')
  expect(worktrees[1].agents[0]).not.toHaveProperty('taskTitle')
})

it('prints short branches and agent metadata in plain output while leaving legacy rows alone', async () => {
  const lines = (await runPs(['worktree', 'ps'])).split('\n')
  expect(lines).toContain('branch feat/json')
  expect(lines).toContain('branch feat/legacy · PR #123 open')
  expect(lines).toContain('  kind: worker  task: Ship the schema fields  dispatch: dispatch_9')
  expect(lines.filter((line) => /^ {2}(kind|task|dispatch):/.test(line))).toHaveLength(1)
})
