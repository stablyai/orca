import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import { WorkspaceCleanupGitEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import { WorkspaceCleanupScanCancelledError } from './workspace-cleanup-scan-primitives'

const NOW = 1_800_000_000_000
const tempDirs: string[] = []
const hungStat = vi.hoisted(() => ({ path: '', started: Promise.withResolvers<void>() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    stat: (...args: Parameters<typeof actual.stat>) => {
      if (resolve(String(args[0])) !== hungStat.path) {
        return actual.stat(...args)
      }
      hungStat.started.resolve()
      return new Promise(() => {})
    }
  }
})

afterEach(() => {
  hungStat.path = ''
  hungStat.started = Promise.withResolvers<void>()
  vi.useRealTimers()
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

function createRepoWithWorktree(): { repo: Repo; worktree: Worktree; repoPath: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-reuse-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  commit(repoPath, 'base.txt')
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(repoPath, ['worktree', 'add', '-b', 'feature', worktreePath, 'main'])
  const repo: Repo = { id: 'r', path: repoPath, displayName: 'r', badgeColor: '', addedAt: 0 }
  const worktree: Worktree = {
    id: `r::${worktreePath}`,
    repoId: 'r',
    path: worktreePath,
    head: commit(worktreePath, 'work.txt'),
    branch: 'refs/heads/feature',
    baseRef: 'origin/main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feature',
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
  return { repo, worktree, repoPath }
}

const local: WorkspaceCleanupLocalGitEvidence = {
  clean: true,
  upstreamAhead: null,
  upstreamBehind: null,
  checkedAt: NOW,
  dirtyFileCount: 0,
  atRiskLocalFiles: { count: 0, samplePaths: [], complete: true }
}

it('reuses only a kept, unchanged, fresh row, and re-reads only ref evidence after a base move', async () => {
  const fixture = createRepoWithWorktree()
  const { repo, repoPath } = fixture
  let worktree = fixture.worktree
  const worktreePath = worktree.path
  // Unlanded HEAD: only the unpushed-commits protection keeps the row.
  let refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  const readLocal = vi.fn(async () => local)
  const readRefs = vi.fn(async () => refs)
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const runPass = async (
    options: { reuse?: boolean; kept?: boolean; now?: number } = {}
  ): Promise<void> => {
    const pass = memo.beginPass({ reuse: options.reuse ?? true, now: options.now ?? NOW })
    const repoRefs = createWorkspaceCleanupRepoRefs(repo)
    await pass.forRepo(repo, {}, repoRefs).read(worktree, null, { readLocal, readRefs })
    pass.commit(options.kept === false ? [] : [worktree.id])
  }
  const reads = () => [readLocal.mock.calls.length, readRefs.mock.calls.length]

  await runPass()
  await runPass()
  expect(reads()).toEqual([1, 1])

  // A would-remove verdict drops the row, so the next pass reads it fresh.
  await runPass({ kept: false })
  await runPass()
  expect(reads()).toEqual([2, 2])

  // Startup and user-asked runs never reuse.
  await runPass({ reuse: false })
  expect(reads()).toEqual([3, 3])

  worktree = { ...worktree, head: commit(worktreePath, 'more.txt') }
  await runPass()
  expect(reads()).toEqual([4, 4])

  // A fetch can land an unlanded HEAD, so only the ref reads repeat.
  const moveBase = (file: string) =>
    git(repoPath, ['update-ref', 'refs/remotes/origin/main', commit(repoPath, file)])
  moveBase('upstream.txt')
  await runPass()
  expect(reads()).toEqual([4, 5])

  // A clock set back, or a day passing, forces a full re-read.
  await runPass({ now: NOW - 60_000 })
  await runPass({ now: NOW + 24 * 60 * 60 * 1000 })
  expect(reads()).toEqual([6, 7])

  // Any remote ref can change a `--not --remotes` answer; a dirty row never asked it.
  const addRemoteRef = (name: string) =>
    git(repoPath, ['update-ref', `refs/remotes/origin/${name}`, 'HEAD'])
  addRemoteRef('other')
  await runPass()
  expect(reads()).toEqual([6, 8])
  readLocal.mockResolvedValue({ ...local, clean: false })
  await runPass({ reuse: false })
  addRemoteRef('another')
  await runPass()
  expect(reads()).toEqual([7, 9])
  readLocal.mockResolvedValue(local)

  // A landed HEAD stays landed as the base moves.
  refs = { merge: { headInDefaultBranch: true, aheadOfDefault: 0 }, unpushed: null }
  await runPass({ reuse: false })
  moveBase('later.txt')
  await runPass()
  expect(reads()).toEqual([8, 10])

  // A landed row still invalidates when its own checkout moves.
  worktree = { ...worktree, head: commit(worktreePath, 'after-landed.txt') }
  await runPass()
  expect(reads()).toEqual([9, 11])
})

it('defers unseen rows past the budget and aborts before spending budget on a cancelled signal', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const secondPath = join(worktree.path, '..', 'wt-2')
  git(repo.path, ['worktree', 'add', '-b', 'feature-2', secondPath, 'main'])
  const second: Worktree = {
    ...worktree,
    id: `r::${secondPath}`,
    path: secondPath,
    branch: 'refs/heads/feature-2'
  }
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: true, aheadOfDefault: 0 },
    unpushed: null
  }
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const aborted = new AbortController()
  aborted.abort()

  const cancelledPass = memo.beginPass({ reuse: true, now: NOW, readBudget: 1 })
  await expect(
    cancelledPass
      .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo), aborted.signal)
      .read(worktree, null, {
        readLocal: async () => local,
        readRefs: async () => refs
      })
  ).rejects.toThrow(WorkspaceCleanupScanCancelledError)

  const pass1 = memo.beginPass({ reuse: true, now: NOW, readBudget: 1 })
  const repoReuse1 = pass1.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  const firstResult = await repoReuse1.read(worktree, null, {
    readLocal: async () => local,
    readRefs: async () => refs
  })
  const secondResult = await repoReuse1.read(second, null, {
    readLocal: async () => local,
    readRefs: async () => refs
  })
  pass1.commit([worktree.id, second.id])

  expect(firstResult).toEqual({ local, refs })
  expect(secondResult).toBe('deferred')
  expect(memo.hasBacklog()).toBe(true)

  const pass2 = memo.beginPass({ reuse: true, now: NOW, readBudget: 1 })
  const repoReuse2 = pass2.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  expect(
    await repoReuse2.read(worktree, null, {
      readLocal: async () => local,
      readRefs: async () => refs
    })
  ).toEqual({ local, refs })
  expect(
    await repoReuse2.read(second, null, {
      readLocal: async () => local,
      readRefs: async () => refs
    })
  ).toEqual({ local, refs })
  pass2.commit([worktree.id, second.id])
  expect(memo.hasBacklog()).toBe(false)
})
