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
import {
  WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS,
  WorkspaceCleanupRemoteRefsCache,
  type WorkspaceCleanupRemoteRefs
} from './workspace-cleanup-remote-refs'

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
})

function refsListing(hash: string): WorkspaceCleanupRemoteRefs {
  return { hash, oidsByBranch: new Map([['main', [hash]]]) }
}

it('reuses remote refs within the freshness window and coalesces concurrent readers', async () => {
  const first = Promise.withResolvers<WorkspaceCleanupRemoteRefs | null>()
  const other = refsListing('other')
  let next = (): Promise<WorkspaceCleanupRemoteRefs | null> => first.promise
  const load = vi.fn(() => next())
  const cache = new WorkspaceCleanupRemoteRefsCache(load)
  const one = cache.read('C:\\Repo', undefined, { now: NOW, reuse: true })
  const two = cache.read('c:/repo', undefined, { now: NOW, reuse: true })
  expect(load).toHaveBeenCalledTimes(1)

  const listing = refsListing('first')
  first.resolve(listing)
  await expect(one).resolves.toBe(listing)
  await expect(two).resolves.toBe(listing)
  await expect(cache.read('c:/repo', undefined, { now: NOW + 1_000, reuse: true })).resolves.toBe(
    listing
  )
  expect(load).toHaveBeenCalledTimes(1)

  // User-asked runs read fresh and do not replace the scheduled pass's cached listing.
  next = async () => other
  await expect(cache.read('c:/repo', undefined, { now: NOW + 2_000, reuse: false })).resolves.toBe(
    other
  )
  expect(load).toHaveBeenCalledTimes(2)
  await expect(cache.read('c:/repo', undefined, { now: NOW + 3_000, reuse: true })).resolves.toBe(
    listing
  )
  expect(load).toHaveBeenCalledTimes(2)

  // A clock set back or the freshness window passing reads Git again.
  next = async () => other
  await expect(cache.read('c:/repo', undefined, { now: NOW - 1_000, reuse: true })).resolves.toBe(
    other
  )
  expect(load).toHaveBeenCalledTimes(3)
  await expect(
    cache.read('c:/repo', undefined, {
      now: NOW - 1_000 + WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS,
      reuse: true
    })
  ).resolves.toBe(other)
  expect(load).toHaveBeenCalledTimes(4)
})

it('keeps the last good remote refs listing during failures and backs off before retrying', async () => {
  const good = refsListing('good')
  const recovered = refsListing('recovered')
  let next = async (): Promise<WorkspaceCleanupRemoteRefs | null> => good
  const load = vi.fn(() => next())
  const cache = new WorkspaceCleanupRemoteRefsCache(load)
  await expect(cache.read('/repo', undefined, { now: NOW, reuse: true })).resolves.toBe(good)

  next = async () => null
  await expect(
    cache.read('/repo', undefined, {
      now: NOW + WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS,
      reuse: true
    })
  ).resolves.toBe(good)
  await expect(
    cache.read('/repo', undefined, {
      now: NOW + WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS + 1,
      reuse: true
    })
  ).resolves.toBe(good)
  expect(load).toHaveBeenCalledTimes(2)

  next = async () => recovered
  await expect(
    cache.read('/repo', undefined, {
      now: NOW + 2 * WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS,
      reuse: true
    })
  ).resolves.toBe(recovered)
  expect(load).toHaveBeenCalledTimes(3)

  // An uncached repo also backs off after a failure instead of retrying every pass.
  next = async () => null
  const uncached = new WorkspaceCleanupRemoteRefsCache(load)
  await expect(uncached.read('/broken', undefined, { now: NOW, reuse: true })).resolves.toBeNull()
  await expect(
    uncached.read('/broken', undefined, { now: NOW + 1, reuse: true })
  ).resolves.toBeNull()
  expect(load).toHaveBeenCalledTimes(4)
})

it('bounds the remote refs cache and evicts the least recently used repo', async () => {
  const load = vi.fn(async (repoPath: string) => refsListing(repoPath))
  const cache = new WorkspaceCleanupRemoteRefsCache(load)
  for (let index = 0; index < 64; index += 1) {
    await cache.read(`/repo-${index}`, undefined, { now: NOW, reuse: true })
  }
  expect(load).toHaveBeenCalledTimes(64)
  await cache.read('/repo-0', undefined, { now: NOW, reuse: true })
  await cache.read('/repo-64', undefined, { now: NOW, reuse: true })
  expect(load).toHaveBeenCalledTimes(65)
  await cache.read('/repo-0', undefined, { now: NOW, reuse: true })
  expect(load).toHaveBeenCalledTimes(65)
  await cache.read('/repo-1', undefined, { now: NOW, reuse: true })
  expect(load).toHaveBeenCalledTimes(66)
})
