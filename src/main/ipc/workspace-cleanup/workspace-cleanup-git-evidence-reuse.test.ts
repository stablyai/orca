import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
import {
  WorkspaceCleanupGitEvidenceReuse,
  type WorkspaceCleanupGitEvidencePass
} from './workspace-cleanup-git-evidence-reuse'
import { readWorkspaceCleanupGitEvidenceSnapshot } from './workspace-cleanup-git-evidence-snapshot'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import { WorkspaceCleanupScanCancelledError } from './workspace-cleanup-scan-primitives'

const NOW = 1_800_000_000_000
const HOUR_MS = 60 * 60 * 1000
const tempDirs: string[] = []
const hungStat = vi.hoisted(() => {
  const waiters: (() => void)[] = []
  return { path: '', calls: 0, waiters }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    stat: (...args: Parameters<typeof actual.stat>) => {
      if (resolve(String(args[0])) !== hungStat.path) {
        return actual.stat(...args)
      }
      hungStat.calls += 1
      return new Promise((answer) => hungStat.waiters.push(() => answer(actual.stat(...args))))
    }
  }
})

afterEach(() => {
  hungStat.path = ''
  hungStat.calls = 0
  hungStat.waiters = []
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

it('reuses only a kept, unchanged, fresh row, and re-proves an unlanded HEAD hours after a base move', async () => {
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
    const pass = await memo.beginPass({ reuse: options.reuse ?? true, now: options.now ?? NOW })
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

  // User-asked runs never reuse.
  await runPass({ reuse: false })
  expect(reads()).toEqual([3, 3])

  worktree = { ...worktree, head: commit(worktreePath, 'more.txt') }
  await runPass()
  expect(reads()).toEqual([4, 4])

  // A fetch can land an unlanded HEAD, so only the ref reads repeat, once they are hours old.
  const moveBase = (file: string) =>
    git(repoPath, ['update-ref', 'refs/remotes/origin/main', commit(repoPath, file)])
  moveBase('upstream.txt')
  await runPass({ now: NOW + HOUR_MS })
  expect(reads()).toEqual([4, 4])
  // The reused row still remembers the base it was proved against.
  await runPass({ now: NOW + 6 * HOUR_MS })
  expect(reads()).toEqual([4, 5])

  // A clock set back, or a day passing, forces a full re-read.
  await runPass({ now: NOW - 60_000 })
  await runPass({ now: NOW + 24 * 60 * 60 * 1000 })
  expect(reads()).toEqual([6, 7])

  // A moved remote ref re-reads a pushed `--not --remotes` answer at once, since a pruned ref can leave
  // its commits unpushed; an unpushed answer waits like base drift, and a dirty row never asked.
  const addRemoteRef = (name: string) =>
    git(repoPath, ['update-ref', `refs/remotes/origin/${name}`, 'HEAD'])
  const unpushed = refs
  refs = { merge: unpushed.merge, unpushed: null }
  await runPass({ reuse: false })
  addRemoteRef('other')
  await runPass({ now: NOW + HOUR_MS })
  expect(reads()).toEqual([7, 9])
  refs = unpushed
  await runPass({ reuse: false })
  addRemoteRef('another')
  await runPass({ now: NOW + HOUR_MS })
  expect(reads()).toEqual([8, 10])
  refs = { merge: unpushed.merge, unpushed: null }
  readLocal.mockResolvedValue({ ...local, clean: false })
  await runPass({ reuse: false })
  addRemoteRef('third')
  await runPass({ now: NOW + HOUR_MS })
  expect(reads()).toEqual([9, 11])
  readLocal.mockResolvedValue(local)

  // A landed HEAD stays landed as the base moves.
  refs = { merge: { headInDefaultBranch: true, aheadOfDefault: 0 }, unpushed: null }
  await runPass({ reuse: false })
  moveBase('later.txt')
  await runPass()
  expect(reads()).toEqual([10, 12])
})

it('reads a row fresh when its index never answers, and stops asking for the rest of the repo', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  const parts = { readLocal: vi.fn(async () => local), readRefs: vi.fn(async () => refs) }
  const pass = await new WorkspaceCleanupGitEvidenceReuse().beginPass({ reuse: true, now: NOW })
  const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  hungStat.path = resolve(repo.path, '.git', 'worktrees', 'wt', 'index')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  const first = reuse.read(worktree, null, parts)
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await first).toEqual({ local, refs })

  // No timer advances here: a second wait on the hung mount would never settle.
  expect(await reuse.read(worktree, null, parts)).toEqual({ local, refs })
  expect(hungStat.calls).toBe(1)
})

it('reads a repo fresh only while a timed-out filesystem read is pending', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const refs: WorkspaceCleanupRefGitEvidence = { unpushed: 'unpushed-commits' }
  const parts = { readLocal: vi.fn(async () => local), readRefs: vi.fn(async () => refs) }
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const first = await memo.beginPass({ reuse: true, now: NOW })
  await first.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo)).read(worktree, null, parts)
  first.commit([worktree.id])

  const pass = await memo.beginPass({ reuse: true, now: NOW })
  const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  let answer!: () => void
  reuse.markFilesystemStalled(new Promise<void>((resolve) => (answer = resolve)))
  await reuse.read(worktree, null, parts)
  expect(parts.readLocal).toHaveBeenCalledTimes(2)

  // A slow mount that answers is not a hung one: the rest of the repo reuses again.
  answer()
  await new Promise((resolve) => setImmediate(resolve))
  await reuse.read(worktree, null, parts)
  expect(parts.readLocal).toHaveBeenCalledTimes(2)
})

it('restores kept rows saved by an earlier process, and reads fresh from a corrupt or foreign file', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-evidence-')))
  tempDirs.push(directory)
  const file = join(directory, 'orca-workspace-cleanup-git-evidence.json')
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  const parts = { readLocal: vi.fn(async () => local), readRefs: vi.fn(async () => refs) }
  // Each pass runs in a new memo, as after a restart.
  const runPass = async (): Promise<unknown> => {
    const memo = new WorkspaceCleanupGitEvidenceReuse(directory)
    const pass = await memo.beginPass({ reuse: true, now: NOW })
    const evidence = await pass
      .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
      .read(worktree, null, parts)
    pass.commit([worktree.id])
    // Reads of the file queue behind the save.
    await readWorkspaceCleanupGitEvidenceSnapshot(directory)
    return evidence
  }

  await runPass()
  expect(await runPass()).toEqual({ local, refs })
  expect(parts.readLocal).toHaveBeenCalledTimes(1)

  const saved = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, '{"version":1,"entries":[[')
  await runPass()
  writeFileSync(file, JSON.stringify({ ...saved, version: saved.version + 1 }))
  await runPass()
  saved.entries[0][1].local.clean = 'yes'
  writeFileSync(file, JSON.stringify(saved))
  await runPass()
  expect(parts.readLocal).toHaveBeenCalledTimes(4)
})

it('reads fresh when saved evidence does not restore in time, and ignores it when it arrives late', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-evidence-')))
  tempDirs.push(directory)
  let refs: WorkspaceCleanupRefGitEvidence = { unpushed: 'unpushed-commits' }
  const parts = { readLocal: async () => local, readRefs: async () => refs }
  const readRow = async (pass: WorkspaceCleanupGitEvidencePass): Promise<unknown> =>
    pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo)).read(worktree, null, parts)
  const earlier = await new WorkspaceCleanupGitEvidenceReuse(directory).beginPass({
    reuse: true,
    now: NOW
  })
  await readRow(earlier)
  earlier.commit([worktree.id])
  await readWorkspaceCleanupGitEvidenceSnapshot(directory)
  // Git now answers differently from the saved row, so a returned row shows which one was used.
  refs = { unpushed: 'unknown-base' }

  hungStat.path = join(directory, 'orca-workspace-cleanup-git-evidence.json')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // A fresh pass never waits on the file: with no timer advanced, a wait would hang here.
  await new WorkspaceCleanupGitEvidenceReuse(directory).beginPass({ reuse: false, now: NOW })

  const abort = new AbortController()
  const stopped = new WorkspaceCleanupGitEvidenceReuse(directory, abort.signal)
  const cancelled = stopped.beginPass({ reuse: true, now: NOW })
  abort.abort()
  await expect(cancelled).rejects.toBeInstanceOf(WorkspaceCleanupScanCancelledError)

  const memo = new WorkspaceCleanupGitEvidenceReuse(directory)
  const waiting = memo.beginPass({ reuse: true, now: NOW })
  await vi.advanceTimersByTimeAsync(8_000)
  const pass = await waiting
  expect(await readRow(pass)).toEqual({ local, refs })
  pass.commit([])

  // The saved row answers after the fallback; it must not come back as reusable evidence.
  hungStat.path = ''
  for (const answer of hungStat.waiters.splice(0)) {
    answer()
  }
  await readWorkspaceCleanupGitEvidenceSnapshot(directory)
  expect(await readRow(await memo.beginPass({ reuse: true, now: NOW }))).toEqual({ local, refs })
})
