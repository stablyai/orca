import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type {
  WorkspaceCleanupGitEvidenceParts,
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import {
  WorkspaceCleanupGitEvidenceReuse,
  type WorkspaceCleanupEvidenceRead,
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
  return { path: '', waiters }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    stat: (...args: Parameters<typeof actual.stat>) => {
      if (resolve(String(args[0])) !== hungStat.path) {
        return actual.stat(...args)
      }
      return new Promise((answer) => hungStat.waiters.push(() => answer(actual.stat(...args))))
    }
  }
})

afterEach(() => {
  hungStat.path = ''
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

type GitState = {
  generation: number
  clean: boolean
  headInDefaultBranch: boolean
  unpushed: WorkspaceCleanupRefGitEvidence['unpushed']
}

/** Git as the reads see it: each answer carries the generation current when it was read. */
function gitAnswering(state: GitState): WorkspaceCleanupGitEvidenceParts {
  return {
    readLocal: async () => ({ ...local, clean: state.clean, upstreamBehind: state.generation }),
    readRefs: async () => ({
      merge: { headInDefaultBranch: state.headInDefaultBranch, aheadOfDefault: state.generation },
      unpushed: state.unpushed
    })
  }
}

/** The generations whose local and ref answers were served: the current one means read fresh. */
function servedFrom(evidence: WorkspaceCleanupEvidenceRead): [number | null, number | undefined] {
  if (!evidence || evidence === 'deferred') {
    throw new Error(`Expected evidence, got ${String(evidence)}`)
  }
  return [evidence.local.upstreamBehind, evidence.refs.merge?.aheadOfDefault]
}

it('serves a kept row only while its inputs are unchanged and fresh, and re-proves an unlanded HEAD hours after a base move', async () => {
  const fixture = createRepoWithWorktree()
  const { repo, repoPath } = fixture
  let worktree = fixture.worktree
  // Unlanded HEAD: only the unpushed-commits protection keeps the row.
  const state: GitState = {
    generation: 0,
    clean: true,
    headInDefaultBranch: false,
    unpushed: 'unpushed-commits'
  }
  const parts = gitAnswering(state)
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  // Git answers differently on every pass, so a served answer shows which pass read it.
  const runPass = async (
    options: { reuse?: boolean; kept?: boolean; now?: number } = {}
  ): Promise<ReturnType<typeof servedFrom>> => {
    state.generation += 1
    const pass = await memo.beginPass({ reuse: options.reuse ?? true, now: options.now ?? NOW })
    const evidence = await pass
      .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
      .read(worktree, null, parts)
    pass.commit(options.kept === false ? [] : [worktree.id])
    return servedFrom(evidence)
  }

  expect(await runPass()).toEqual([1, 1])
  expect(await runPass()).toEqual([1, 1])

  // A would-remove verdict drops the row, so the next pass reads it fresh.
  expect(await runPass({ kept: false })).toEqual([1, 1])
  expect(await runPass()).toEqual([4, 4])

  // User-asked runs never reuse.
  expect(await runPass({ reuse: false })).toEqual([5, 5])

  worktree = { ...worktree, head: commit(worktree.path, 'more.txt') }
  expect(await runPass()).toEqual([6, 6])

  // A fetch can land an unlanded HEAD, so only the ref half is re-read, once it is hours old.
  const moveBase = (file: string) =>
    git(repoPath, ['update-ref', 'refs/remotes/origin/main', commit(repoPath, file)])
  moveBase('upstream.txt')
  expect(await runPass({ now: NOW + HOUR_MS })).toEqual([6, 6])
  // The reused row still remembers the base it was proved against.
  expect(await runPass({ now: NOW + 6 * HOUR_MS })).toEqual([6, 8])

  // A clock set back, or a day passing, forces a full re-read.
  expect(await runPass({ now: NOW - 60_000 })).toEqual([9, 9])
  expect(await runPass({ now: NOW + 24 * HOUR_MS })).toEqual([10, 10])

  // A moved remote ref re-reads a pushed `--not --remotes` answer at once, since a pruned ref can leave
  // its commits unpushed; an unpushed answer waits like base drift, and a dirty row never asked.
  const addRemoteRef = (name: string) =>
    git(repoPath, ['update-ref', `refs/remotes/origin/${name}`, 'HEAD'])
  state.unpushed = null
  expect(await runPass({ reuse: false })).toEqual([11, 11])
  addRemoteRef('other')
  expect(await runPass({ now: NOW + HOUR_MS })).toEqual([11, 12])
  state.unpushed = 'unpushed-commits'
  expect(await runPass({ reuse: false })).toEqual([13, 13])
  addRemoteRef('another')
  expect(await runPass({ now: NOW + HOUR_MS })).toEqual([13, 13])
  state.unpushed = null
  state.clean = false
  expect(await runPass({ reuse: false })).toEqual([15, 15])
  addRemoteRef('third')
  expect(await runPass({ now: NOW + HOUR_MS })).toEqual([15, 15])
  state.clean = true

  // A landed HEAD stays landed as the base moves.
  state.headInDefaultBranch = true
  expect(await runPass({ reuse: false })).toEqual([17, 17])
  moveBase('later.txt')
  expect(await runPass()).toEqual([17, 17])
})

it('reads a row fresh when its index never answers, and stops asking for the rest of the repo', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const refs: WorkspaceCleanupRefGitEvidence = {
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    unpushed: 'unpushed-commits'
  }
  const parts = { readLocal: async () => local, readRefs: async () => refs }
  const pass = await new WorkspaceCleanupGitEvidenceReuse().beginPass({ reuse: true, now: NOW })
  const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  hungStat.path = resolve(repo.path, '.git', 'worktrees', 'wt', 'index')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  const first = reuse.read(worktree, null, parts)
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await first).toEqual({ local, refs })

  // No timer advances here: a second wait on the hung mount would never settle.
  expect(await reuse.read(worktree, null, parts)).toEqual({ local, refs })
})

it('reads a repo fresh only while a timed-out filesystem read is pending', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const state: GitState = {
    generation: 1,
    clean: true,
    headInDefaultBranch: false,
    unpushed: 'unpushed-commits'
  }
  const parts = gitAnswering(state)
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const first = await memo.beginPass({ reuse: true, now: NOW })
  await first.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo)).read(worktree, null, parts)
  first.commit([worktree.id])
  state.generation = 2

  const pass = await memo.beginPass({ reuse: true, now: NOW })
  const reuse = pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
  let answer!: () => void
  reuse.markFilesystemStalled(new Promise<void>((resolve) => (answer = resolve)))
  expect(servedFrom(await reuse.read(worktree, null, parts))).toEqual([2, 2])

  // A slow mount that answers is not a hung one: the rest of the repo reuses again.
  answer()
  await new Promise((resolve) => setImmediate(resolve))
  expect(servedFrom(await reuse.read(worktree, null, parts))).toEqual([1, 1])
})

it('restores kept rows saved by an earlier process, and reads fresh from a corrupt or foreign file', async () => {
  const { repo, worktree } = createRepoWithWorktree()
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-evidence-')))
  tempDirs.push(directory)
  const file = join(directory, 'orca-workspace-cleanup-git-evidence.json')
  const state: GitState = {
    generation: 0,
    clean: true,
    headInDefaultBranch: false,
    unpushed: 'unpushed-commits'
  }
  const parts = gitAnswering(state)
  // Each pass runs in a new memo, as after a restart, and Git answers differently each time.
  const runPass = async (): Promise<ReturnType<typeof servedFrom>> => {
    state.generation += 1
    const memo = new WorkspaceCleanupGitEvidenceReuse(directory)
    const pass = await memo.beginPass({ reuse: true, now: NOW })
    const evidence = await pass
      .forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
      .read(worktree, null, parts)
    pass.commit([worktree.id])
    // Reads of the file queue behind the save.
    await readWorkspaceCleanupGitEvidenceSnapshot(directory)
    return servedFrom(evidence)
  }

  expect(await runPass()).toEqual([1, 1])
  expect(await runPass()).toEqual([1, 1])

  const saved = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, '{"version":1,"entries":[[')
  expect(await runPass()).toEqual([3, 3])
  writeFileSync(file, JSON.stringify({ ...saved, version: saved.version + 1 }))
  expect(await runPass()).toEqual([4, 4])
  saved.entries[0][1].local.clean = 'yes'
  writeFileSync(file, JSON.stringify(saved))
  expect(await runPass()).toEqual([5, 5])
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
  // With no read budget left, the row gets no evidence rather than the unread saved one.
  const waiting = memo.beginPass({ reuse: true, now: NOW, readBudget: 0 })
  await vi.advanceTimersByTimeAsync(8_000)
  const pass = await waiting
  expect(await readRow(pass)).toBe('deferred')
  pass.commit([])

  // The saved row answers after the fallback; it must not come back as reusable evidence,
  // and a pass that read only part of the fleet must not have replaced the file.
  hungStat.path = ''
  for (const answer of hungStat.waiters.splice(0)) {
    answer()
  }
  const file = await readWorkspaceCleanupGitEvidenceSnapshot(directory)
  expect(file.get(worktree.id)?.refs).toEqual({ unpushed: 'unpushed-commits' })
  expect(await readRow(await memo.beginPass({ reuse: true, now: NOW }))).toEqual({ local, refs })
})
