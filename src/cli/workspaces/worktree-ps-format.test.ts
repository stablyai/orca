import { expect, it } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { formatWorktreePs } from './worktree-ps-format'

const NOW = Date.UTC(2027, 0, 1)
const ACTIVE_AT = NOW - 5 * 60_000

function psRow(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  return {
    workspaceKind: 'git',
    worktreeId: 'repo-1::/work/probe',
    repoId: 'repo-1',
    repo: 'orca',
    path: '/work/probe',
    branch: 'refs/heads/feat/probe',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: '',
    workspaceStatus: 'todo',
    sortOrder: 0,
    lastActivityAt: ACTIVE_AT,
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

function agentRow(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    parentPaneKey: null,
    state: 'done',
    agentType: 'claude',
    prompt: 'first line of the original prompt',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: 'finished',
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: ACTIVE_AT - 60_000,
    updatedAt: ACTIVE_AT,
    ...overrides
  }
}

function resultOf(worktrees: RuntimeWorktreePsSummary[]) {
  return {
    worktrees,
    totalCount: worktrees.length,
    truncated: false,
    hostScope: { hostIds: ['local' as const], omittedHostIds: [] }
  }
}

it('prints kind, task title, dispatch id and a short branch for an agent row', () => {
  const output = formatWorktreePs(
    resultOf([
      psRow({
        agents: [
          agentRow({
            kind: 'worker',
            taskTitle: 'Fix the login redirect loop',
            dispatchId: 'dispatch_123',
            prompt: 'first line of the prompt only',
            lastAssistantMessage: 'pushed the fix'
          })
        ]
      })
    ]),
    NOW
  )
  const lines = output.split('\n')
  expect(lines).toContain('branch feat/probe')
  expect(output).not.toContain('refs/heads/')
  expect(lines).toContain('  last asked: first line of the prompt only')
  expect(lines).toContain('  last said: pushed the fix')
  expect(lines).toContain(
    '  kind: worker  task: Fix the login redirect loop  dispatch: dispatch_123'
  )
})

it('prints each present metadata field and omits the rest', () => {
  const output = formatWorktreePs(
    resultOf([
      psRow({
        agents: [
          agentRow({
            paneKey: 'tab-1:reviewer',
            kind: 'reviewer',
            taskTitle: 'Review the redirect fix',
            dispatchId: 'dispatch_review',
            updatedAt: ACTIVE_AT - 1000
          }),
          agentRow({
            paneKey: 'tab-1:chat',
            kind: 'chat',
            taskTitle: null,
            updatedAt: ACTIVE_AT - 2000
          })
        ]
      })
    ]),
    NOW
  )
  const lines = output.split('\n')
  expect(lines).toContain(
    '  kind: reviewer  task: Review the redirect fix  dispatch: dispatch_review'
  )
  expect(lines).toContain('  kind: chat')
  expect(output).not.toContain('undefined')
})

it('keeps legacy rows without kind, task title or dispatch free of empty metadata lines', () => {
  const output = formatWorktreePs(
    resultOf([psRow({ branch: 'refs/heads/feat/legacy', agents: [agentRow()] })]),
    NOW
  )
  const lines = output.split('\n')
  expect(lines).toContain('feat/legacy · orca · host=unverifiable · active 5m ago')
  expect(lines).toContain('branch feat/legacy')
  expect(lines).toContain('agent claude idle, 5m ago')
  expect(lines).toContain('  last asked: first line of the original prompt')
  expect(lines).toContain('  last said: finished')
  expect(lines.filter((line) => /^ {2}(kind|task|dispatch):/.test(line))).toEqual([])
  expect(output).not.toContain('undefined')
})

it('does not add a task line to a legacy row that already carried only a task title', () => {
  const output = formatWorktreePs(
    resultOf([
      psRow({
        branch: 'refs/heads/feat/legacy-title',
        agents: [agentRow({ taskTitle: 'Legacy host task title' })]
      })
    ]),
    NOW
  )
  const lines = output.split('\n')
  expect(lines).toContain('branch feat/legacy-title')
  expect(lines).toContain('agent claude idle, 5m ago')
  expect(lines.filter((line) => /^ {2}(kind|task|dispatch):/.test(line))).toEqual([])
})

it('strips only refs/heads and leaves plain, tag, remote, detached and missing branches sane', () => {
  const render = (overrides: Partial<RuntimeWorktreePsSummary>) =>
    formatWorktreePs(resultOf([psRow(overrides)]), NOW).split('\n')

  expect(render({ branch: 'refs/heads/feat/x' })).toContain('branch feat/x')
  expect(render({ branch: 'main' })).toContain('branch main')
  expect(render({ branch: 'refs/tags/v1.0.0' })).toContain('branch refs/tags/v1.0.0')
  expect(render({ branch: 'refs/remotes/origin/main' })).toContain(
    'branch refs/remotes/origin/main'
  )
  expect(
    render({ branch: 'refs/heads/', displayName: 'empty ref' }).some((line) =>
      line.startsWith('branch ')
    )
  ).toBe(false)

  const detached = render({ branch: '', detachedHead: true, displayName: 'detached work' })
  expect(detached).toContain('detached work · orca · host=unverifiable · active 5m ago')
  expect(detached.some((line) => line.startsWith('branch '))).toBe(false)

  const missing = psRow({ displayName: 'no branch' })
  Reflect.deleteProperty(missing, 'branch')
  const missingLines = formatWorktreePs(resultOf([missing]), NOW).split('\n')
  expect(missingLines).toContain('no branch · orca · host=unverifiable · active 5m ago')
  expect(missingLines.some((line) => line.startsWith('branch '))).toBe(false)
})
