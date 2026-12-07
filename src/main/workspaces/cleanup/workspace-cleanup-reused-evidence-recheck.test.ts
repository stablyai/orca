import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRun } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { readWorkspaceCleanupGitEvidenceSnapshot } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-snapshot'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const HOUR_MS = 60 * 60 * 1000
const tempDirs: string[] = []
let runner: WorkspaceCleanupRunner | undefined

afterEach(() => {
  runner?.stop()
  runner = undefined
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, args: string[]): void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    delete env[name]
  }
  execFileSync('git', args, { cwd, encoding: 'utf8', env })
}

it('re-reads Git before removing a workspace whose reused evidence says clean and landed', async () => {
  // Activity is read from the checkout's real file times too, so the clock starts from them.
  const createdAt = Date.now()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-recheck-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  git(root, ['init', '--bare', join(root, 'remote.git')])
  git(root, ['init', '-b', 'main', repoPath])
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['remote', 'add', 'origin', join(root, 'remote.git')])
  git(repoPath, ['push', '-u', 'origin', 'main'])
  // HEAD is main's tip: clean, landed and unchanged, so only the one-day rule's clock holds it.
  git(repoPath, ['worktree', 'add', '-b', 'feature', worktreePath, 'main'])
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '',
    addedAt: 0
  }
  const worktreeId = `${repo.id}::${worktreePath}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields the scan reads.
  const summary = {
    workspaceKind: 'git',
    worktreeId,
    repoId: repo.id,
    path: worktreePath,
    displayName: 'feature',
    branch: 'refs/heads/feature',
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt,
    lastActivityAt: createdAt,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getSettings: () => ({
      workspaceCleanupPolicy: {
        ...getDefaultWorkspaceCleanupRules(),
        unchanged: { enabled: true, afterDays: 1 }
      }
    }),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the host services one cleanup run uses.
  const runtime = {
    onClientEvent: () => () => {},
    getWorktreePs: async () => ({ truncated: false, worktrees: [summary] }),
    listRepos: () => [repo],
    getExistingOrchestrationDb: () => null,
    listHostPRCacheWorktrees: async () => ({ worktrees: [], repos: [] }),
    getRepoPRForBranch: async () => null,
    notifyWorkspaceCleanupRunFinished: () => {},
    listConnectedClientSessions: () => [],
    listTerminals: async () => ({ terminals: [], truncated: false }),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    workspaceLifecycle: new WorkspaceLifecycleQueue(),
    // Forced on purpose: only the recheck, not Git's own refusal, may keep the uncommitted work.
    removeManagedWorktree: async () => {
      git(repoPath, ['worktree', 'remove', '--force', worktreePath])
      return {}
    }
  } as unknown as OrcaRuntimeService
  const historyDirectory = join(root, 'history')
  mkdirSync(historyDirectory)
  vi.useFakeTimers({ toFake: ['Date'] })
  runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
  runner.start()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives one scheduled pass without waiting for the runner's timer.
  const scheduled = runner as unknown as {
    execute: (trigger: 'hourly') => Promise<WorkspaceCleanupRun>
  }
  const rowOf = (run: WorkspaceCleanupRun) => run.rows.find((row) => row.worktreeId === worktreeId)

  // Two hours before the rule is due the row is kept, and its clean, landed evidence is memoized.
  vi.setSystemTime(createdAt + 22 * HOUR_MS)
  expect(rowOf(await scheduled.execute('hourly'))).toMatchObject({ outcome: 'kept' })

  // Uncommitted work that moves none of the memo's inputs: HEAD, index and activity stay put.
  writeFileSync(join(worktreePath, 'README.md'), 'uncommitted\n')
  vi.setSystemTime(createdAt + 25 * HOUR_MS)
  expect(rowOf(await scheduled.execute('hourly'))).toMatchObject({
    outcome: 'kept',
    keepCause: 'uncommitted-changes',
    keptOnRecheck: true
  })
  expect(existsSync(join(worktreePath, 'README.md'))).toBe(true)
  // The pass saves its Git evidence in the background; reads of the file queue behind that save.
  await readWorkspaceCleanupGitEvidenceSnapshot(historyDirectory)
})
