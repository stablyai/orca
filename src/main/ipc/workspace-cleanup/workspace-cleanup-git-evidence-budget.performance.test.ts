import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../git/command-runner/git-exec-file'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import { WORKSPACE_CLEANUP_PASS_READ_BUDGET } from './workspace-cleanup-git-evidence-budget'
import { WorkspaceCleanupGitEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import { mapWorkspaceCleanupWithConcurrency } from './workspace-cleanup-scan-primitives'

// Perf contract for the cleanup runner's Git read budget: a profile with 746 worktrees ran ~192 git
// subprocesses a minute because every pass re-read every unlanded row after any fetch, and a fresh
// pass read the whole fleet at once. Reverting the budget makes the first pass below read all 750 rows.

const gitSpawns = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: (...args: Parameters<typeof actual.gitExecFileAsync>) => {
      gitSpawns.count += 1
      return actual.gitExecFileAsync(...args)
    }
  }
})

const NOW = 1_800_000_000_000
const PASS_MS = 10 * 60 * 1000
const FLEET = 750
const tempDirs: string[] = []

afterEach(() => {
  gitSpawns.count = 0
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-m', file])
  return git(cwd, ['rev-parse', 'HEAD'])
}

/** One real repo; each worktree is only the `.git` pointer and index file the fingerprint stats. */
function createFleet(): { repo: Repo; worktrees: Worktree[]; root: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-budget-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  const head = commit(repoPath, 'base.txt')
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const repo: Repo = { id: 'r', path: repoPath, displayName: 'r', badgeColor: '', addedAt: 0 }
  const worktrees = Array.from({ length: FLEET }, (_, index): Worktree => {
    const path = join(root, 'worktrees', `wt-${index}`)
    const gitDir = join(root, 'gitdirs', `wt-${index}`)
    mkdirSync(path, { recursive: true })
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(path, '.git'), `gitdir: ${gitDir}\n`)
    writeFileSync(join(gitDir, 'index'), '')
    return {
      id: `r::${path}`,
      repoId: 'r',
      path,
      head,
      branch: `refs/heads/feature-${index}`,
      baseRef: 'origin/main',
      isBare: false,
      isMainWorktree: false,
      displayName: `feature-${index}`,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
  })
  return { repo, worktrees, root }
}

it('reads at most one budget of a 750-worktree fleet per pass, resumes where it stopped, and reads nothing once unchanged', async () => {
  const { repo, worktrees, root } = createFleet()
  // Clean, pushed and unlanded: the commonest kept row, and the one any fetch makes stale.
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: null
  }
  const localReads = new Map<string, number>()
  const refReads = new Map<string, number>()
  const bump = (reads: Map<string, number>, id: string): void => {
    reads.set(id, (reads.get(id) ?? 0) + 1)
  }
  const total = (reads: Map<string, number>): number =>
    [...reads.values()].reduce((sum, count) => sum + count, 0)
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  let now = NOW
  const runPass = async (): Promise<{
    deferred: number
    backlog: boolean
    read: number
    spawns: number
  }> => {
    now += PASS_MS
    const checkedAt = now
    const readsBefore = total(localReads) + total(refReads)
    const spawnsBefore = gitSpawns.count
    const pass = await memo.beginPass({
      reuse: true,
      now,
      readBudget: WORKSPACE_CLEANUP_PASS_READ_BUDGET
    })
    const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
    const local: WorkspaceCleanupLocalGitEvidence = {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt,
      dirtyFileCount: 0,
      atRiskLocalFiles: { count: 0, samplePaths: [], complete: true }
    }
    // Match the scan's bounded fan-out so the tail cannot spend the queue's share first.
    const answers = await mapWorkspaceCleanupWithConcurrency(worktrees, 3, (worktree) =>
      reuse.read(worktree, null, {
        readLocal: async () => {
          bump(localReads, worktree.id)
          return local
        },
        readRefs: async () => {
          bump(refReads, worktree.id)
          return refs
        }
      })
    )
    const deferred = answers.filter((halves) => halves === 'deferred').length
    pass.commit(worktrees.map((worktree) => worktree.id))
    return {
      deferred,
      backlog: memo.hasBacklog(),
      read: total(localReads) + total(refReads) - readsBefore,
      spawns: gitSpawns.count - spawnsBefore
    }
  }

  // Cold fleet: 80 rows a pass (the other 20 reads are held for rows that change), both halves each.
  expect(await runPass()).toMatchObject({ read: 160, deferred: 670, backlog: true })
  for (let pass = 2; pass <= 9; pass += 1) {
    expect((await runPass()).read).toBe(160)
  }
  expect(await runPass()).toMatchObject({ read: 60, deferred: 0, backlog: false })
  expect([localReads.size, total(localReads), total(refReads)]).toEqual([FLEET, FLEET, FLEET])

  // Nothing changed: no evidence read, only the repo's remote-ref listing and base lookup.
  const steady = await runPass()
  expect(steady).toMatchObject({ read: 0, deferred: 0, backlog: false })
  expect(steady.spawns).toBe(2)

  // A fetch moves the base: every row is stale at once, yet a pass refreshes 80 and the rest keep their answer.
  git(repo.path, ['update-ref', 'refs/remotes/origin/main', commit(repo.path, 'upstream.txt')])
  expect(await runPass()).toMatchObject({ read: 80, deferred: 0, backlog: false })

  // A checkout that changes goes ahead of the queue, even when the scan reaches it last.
  const last = worktrees[FLEET - 1]
  const lastIndex = join(root, 'gitdirs', `wt-${FLEET - 1}`, 'index')
  utimesSync(lastIndex, new Date(NOW), new Date(NOW))
  expect((await runPass()).read).toBe(82)
  expect(localReads.get(last.id)).toBe(2)

  // The stale rows take turns: eight more passes reach every one of them exactly once.
  for (let pass = 0; pass < 8; pass += 1) {
    await runPass()
  }
  expect([...refReads.values()].every((count) => count === 2)).toBe(true)
  expect((await runPass()).read).toBe(0)
})

it('keeps a changed checkout ahead of the queue after one pass had no read left for it', async () => {
  const { repo, worktrees, root } = createFleet()
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: null
  }
  const localReads = new Map<string, number>()
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  let now = NOW
  const runPass = async (budget: number): Promise<void> => {
    now += PASS_MS
    const local: WorkspaceCleanupLocalGitEvidence = {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: now,
      dirtyFileCount: 0,
      atRiskLocalFiles: { count: 0, samplePaths: [], complete: true }
    }
    const pass = await memo.beginPass({ reuse: true, now, readBudget: budget })
    const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
    await mapWorkspaceCleanupWithConcurrency(worktrees, 3, (worktree) =>
      reuse.read(worktree, null, {
        readLocal: async () => {
          localReads.set(worktree.id, (localReads.get(worktree.id) ?? 0) + 1)
          return local
        },
        readRefs: async () => refs
      })
    )
    pass.commit(worktrees.map((worktree) => worktree.id))
  }
  await runPass(Number.POSITIVE_INFINITY)

  // A fetch makes every row stale while 30 checkouts change: more than the 20 reads held back for them.
  git(repo.path, ['update-ref', 'refs/remotes/origin/main', commit(repo.path, 'upstream.txt')])
  const changed = worktrees.slice(-30)
  for (let index = FLEET - 30; index < FLEET; index += 1) {
    const indexPath = join(root, 'gitdirs', `wt-${index}`, 'index')
    utimesSync(indexPath, new Date(NOW), new Date(NOW))
  }
  await runPass(WORKSPACE_CLEANUP_PASS_READ_BUDGET)
  await runPass(WORKSPACE_CLEANUP_PASS_READ_BUDGET)
  expect(changed.map((worktree) => localReads.get(worktree.id))).toEqual(changed.map(() => 2))
})
