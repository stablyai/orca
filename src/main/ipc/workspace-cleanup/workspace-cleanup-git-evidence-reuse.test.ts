import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import { WorkspaceCleanupGitEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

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

it('reads a row fresh when its index never answers, and stops asking for the rest of the repo', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  const parts = { readLocal: async () => local, readRefs: async () => refs }
  const reuse = new WorkspaceCleanupGitEvidenceReuse()
    .beginPass({ reuse: true, now: NOW })
    .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  hungStat.path = resolve(repo.path, '.git', 'worktrees', 'wt', 'index')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  const first = reuse.read(worktree, null, parts)
  // The real .git read can finish after the fake clock has passed the deadline.
  await hungStat.started.promise
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await first).toEqual({ local, refs })

  // No timer advances here: a second wait on the hung mount would never settle.
  expect(await reuse.read(worktree, null, parts)).toEqual({ local, refs })
})

it('keeps a row that waits for budget while its index never answers, and reuses it once it does', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  let available = true
  const parts = {
    readLocal: async () => (available ? local : null),
    readRefs: async () => (available ? refs : { ...refs, unpushed: null })
  }
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const runPass = async (readBudget?: number): Promise<unknown> => {
    const pass = memo.beginPass({ reuse: true, now: NOW, readBudget })
    const read = pass
      .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
      .read(worktree, null, parts)
    if (hungStat.path) {
      await hungStat.started.promise
      await vi.advanceTimersByTimeAsync(8_000)
    }
    const halves = await read
    pass.commit([worktree.id])
    return halves
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  expect(await runPass()).toEqual({ local, refs })
  available = false

  hungStat.path = resolve(repo.path, '.git', 'worktrees', 'wt', 'index')
  // Out of budget with unreadable keys, the row waits unread.
  expect(await runPass(0)).toBe('deferred')

  hungStat.path = ''
  expect(await runPass()).toEqual({ local, refs })
})
