import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RemoveManagedWorktreeOptions } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'

installRealWorkerThreadChildProcesses()

const tempDirs: string[] = []
const openDbs: { close: () => void }[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createRepoWithSquashedFeature(branch: string): {
  repo: Repo
  worktreeId: string
  worktreePath: string
  prHead: string
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-squash-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  mkdirSync(repoPath, { recursive: true })
  git(repoPath, ['init', '-b', 'main'])
  git(repoPath, ['config', 'user.email', 'test@example.com'])
  git(repoPath, ['config', 'user.name', 'Test'])
  git(repoPath, ['config', 'maintenance.auto', 'false'])
  git(repoPath, ['config', 'gc.auto', '0'])
  writeFileSync(join(repoPath, 'file.txt'), 'base\n')
  git(repoPath, ['add', 'file.txt'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  writeFileSync(join(worktreePath, 'file.txt'), 'branch change\n')
  git(worktreePath, ['add', 'file.txt'])
  git(worktreePath, ['commit', '-m', 'feature commit'])
  const prHead = git(worktreePath, ['rev-parse', 'HEAD'])
  // Rewritten squash commit on main so pure Git ancestry/patch-id proof cannot prove merge.
  writeFileSync(join(repoPath, 'file.txt'), 'squashed and edited on main\n')
  git(repoPath, ['add', 'file.txt'])
  git(repoPath, ['commit', '-m', 'squash merge (#99)'])
  const repo: Repo = {
    id: `repo-${branch.replace(/\W+/g, '-')}`,
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git'
  }
  return { repo, worktreeId: `${repo.id}::${worktreePath}`, worktreePath, prHead }
}

const NOW = 2_000_000_000_000
const OLD_ACTIVITY = NOW - 2 * 60 * 60 * 1000

function seedSettledBotWorker(db: OrchestrationDb, dispatchId: string, worktreeId: string): void {
  db.db.prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot work')`).run()
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status, origin_ref)
       VALUES (?, 'run-1', ?, ?, 'completed', 'bot-item:item-1')`
    )
    .run(dispatchId, `task-${dispatchId}`, `worker:${dispatchId}`)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
       VALUES (?, 'succeeded', ?, ?, ?)`
    )
    .run(
      dispatchId,
      worktreeId,
      `worker:${dispatchId}`,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    )
  const createdAt = new Date(OLD_ACTIVITY - 30_000).toISOString().replace('T', ' ').slice(0, 19)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
         ownership_state, release_state, created_at
       ) VALUES (?, ?, ?, ?, ?, 'released', 'released', ?)`
    )
    .run(`res-${dispatchId}`, dispatchId, dispatchId, worktreeId, `worker:${dispatchId}`, createdAt)
}

function makePR(overrides: Partial<PRInfo>): PRInfo {
  return {
    number: 99,
    title: 'Squash PR',
    state: 'merged',
    url: 'https://github.com/stablyai/orca/pull/99',
    checksStatus: 'success',
    updatedAt: '2026-04-01T00:00:00Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

async function runCleanupScenario(args: {
  branch: string
  pr: PRInfo
  worktreeBaseRef?: string
  beforeRemove?: (worktreePath: string) => void
  agentTiming?: 'idle' | 'already-working' | 'after-idle-proof' | 'unknown-after-idle-proof'
}) {
  const {
    repo: baseRepo,
    worktreeId,
    worktreePath,
    prHead
  } = createRepoWithSquashedFeature(args.branch)
  const repo: Repo = args.worktreeBaseRef
    ? { ...baseRepo, worktreeBaseRef: args.worktreeBaseRef }
    : baseRepo
  const db = new OrchestrationDb(':memory:')
  openDbs.push({ close: () => db.close() })
  seedSettledBotWorker(db, `disp-${args.branch}`, worktreeId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides the summary fields exercised by cleanup.
  const summary = {
    workspaceKind: 'git',
    worktreeId,
    repoId: repo.id,
    displayName: args.branch,
    branch: `refs/heads/${args.branch}`,
    path: worktreePath,
    isMainWorktree: false,
    isPinned: false,
    isArchived: false,
    isActive: false,
    createdAt: OLD_ACTIVITY - 60_000,
    lastActivityAt: OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
  const prData = { ...args.pr, headSha: args.pr.headSha ?? prHead }
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getWorktreeMeta: () => undefined,
    getGitHubCache: () => ({
      pr: { [`${repo.id}::${args.branch}`]: { data: prData, fetchedAt: NOW - 1_000 } },
      issue: {}
    })
  })
  let capturedOptions: RemoveManagedWorktreeOptions | undefined
  let terminalActivity: 'idle' | 'working' | 'unknown' =
    args.agentTiming === 'already-working' ? 'working' : 'idle'
  const activityAfterIdleProof =
    args.agentTiming === 'after-idle-proof'
      ? 'working'
      : args.agentTiming === 'unknown-after-idle-proof'
        ? 'unknown'
        : null
  const terminalId = `${worktreeId}@@cleanup-fixture`
  let workingTerminalStopped = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub exposes only cleanup host methods and delegates deletion to real removeWorktree.
  const runtime = {
    getWorktreePs: () => Promise.resolve({ truncated: false, worktrees: [summary] }),
    getExistingOrchestrationDb: () => db,
    listConnectedClientSessions: () => [],
    listTerminals: () => Promise.resolve({ terminals: [], truncated: false }),
    getLocalProvider: () => ({
      listProcesses: async () => (args.agentTiming ? [{ id: terminalId }] : []),
      inspectProcess: async () => {
        if (terminalActivity === 'unknown') {
          throw new Error('PTY inspection could not verify liveness')
        }
        const observed =
          terminalActivity === 'working'
            ? { foregroundProcess: 'claude', hasChildProcesses: true }
            : { foregroundProcess: 'zsh', hasChildProcesses: false }
        if (terminalActivity === 'idle' && activityAfterIdleProof) {
          queueMicrotask(() => {
            terminalActivity = activityAfterIdleProof
          })
        }
        return observed
      }
    }),
    workspaceLifecycle: new WorkspaceLifecycleQueue(),
    removeManagedWorktree: (_selector: string, options: RemoveManagedWorktreeOptions = {}) => {
      capturedOptions = options
      workingTerminalStopped = terminalActivity === 'working'
      args.beforeRemove?.(worktreePath)
      return removeWorktree(
        repo.path,
        worktreePath,
        false,
        options.verifiedMergedBranch ? { verifiedMergedBranch: options.verifiedMergedBranch } : {}
      )
    }
  } as unknown as OrcaRuntimeService

  const [workspace] = await collectWorkspaceCleanupWorkspaces({
    store,
    runtime,
    globalRules: getDefaultWorkspaceCleanupRules(),
    now: NOW,
    readPairedFolderChildren: () => Promise.resolve({ complete: true, children: [] })
  })
  const [result] = await removeWorkspacesForCleanup({
    runtime,
    store,
    globalRules: getDefaultWorkspaceCleanupRules,
    now: () => NOW,
    removals: [{ workspace: workspace!, ref: workspace!.ref, reason: 'bot-workspace' }]
  })
  return {
    repo,
    worktreePath,
    prHead,
    capturedOptions,
    workingTerminalStopped,
    outcome: result!.outcome
  }
}

describe('workspace cleanup squash-merged branch deletion', () => {
  it('deletes the local branch of a squash-merged PR when HEAD still matches the merged PR', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'bot/squash-merged',
      agentTiming: 'idle',
      pr: makePR({ state: 'merged' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toEqual({
      branchName: 'bot/squash-merged',
      headOid: prHead
    })
    expect(outcome).toEqual({ outcome: 'removed', reason: 'bot-workspace' })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['branch', '--list', 'bot/squash-merged'])).toBe('')
  })

  it.each([
    ['already-working', 'terminal-running'],
    ['after-idle-proof', 'terminal-running'],
    ['unknown-after-idle-proof', 'terminal-unknown']
  ] as const)(
    'keeps a checkout and branch when the terminal is %s',
    async (agentTiming, keepCause) => {
      const branch = `bot/${agentTiming}`
      const { repo, worktreePath, outcome, workingTerminalStopped } = await runCleanupScenario({
        branch,
        agentTiming,
        pr: makePR({ state: 'merged' })
      })
      expect({
        outcome: outcome.outcome,
        keepCause: outcome.keepCause,
        workingTerminalStopped,
        checkoutExists: existsSync(worktreePath),
        branchExists: git(repo.path, ['branch', '--list', branch]) !== ''
      }).toEqual({
        outcome: 'kept',
        keepCause,
        workingTerminalStopped: false,
        checkoutExists: true,
        branchExists: true
      })
    }
  )

  it('keeps uncommitted bytes and the branch if Git sees a late modification', async () => {
    const branch = 'bot/late-uncommitted'
    const { repo, worktreePath, outcome } = await runCleanupScenario({
      branch,
      pr: makePR({ state: 'merged' }),
      beforeRemove: (worktreePath) => {
        writeFileSync(join(worktreePath, 'file.txt'), 'uncommitted work\n')
      }
    })
    expect(outcome.outcome).toBe('failed')
    expect(readFileSync(join(worktreePath, 'file.txt'), 'utf8')).toBe('uncommitted work\n')
    expect(git(repo.path, ['rev-parse', '--verify', `refs/heads/${branch}`])).toBeTruthy()
  })

  it('preserves the local branch if a new commit lands between recheck and removal', async () => {
    let lateHead = ''
    const { repo, worktreePath, outcome } = await runCleanupScenario({
      branch: 'bot/late-commit',
      pr: makePR({ state: 'merged' }),
      beforeRemove: (wtPath) => {
        writeFileSync(join(wtPath, 'late.txt'), 'late work\n')
        git(wtPath, ['add', 'late.txt'])
        git(wtPath, ['commit', '-m', 'late local commit'])
        lateHead = git(wtPath, ['rev-parse', 'HEAD'])
      }
    })

    expect(outcome).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'bot/late-commit'
    })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/bot/late-commit'])).toBe(lateHead)
  })

  it('preserves the local branch for a closed unmerged PR without passing verifiedMergedBranch', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'bot/closed-pr',
      pr: makePR({ state: 'closed' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toBeUndefined()
    expect(outcome).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'bot/closed-pr'
    })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/bot/closed-pr'])).toBe(prHead)
  })

  it('refuses verifiedMergedBranch when the branch matches repo.worktreeBaseRef', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'develop',
      worktreeBaseRef: 'develop',
      pr: makePR({ state: 'merged' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toBeUndefined()
    expect(outcome).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'develop'
    })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/develop'])).toBe(prHead)
  })
})
