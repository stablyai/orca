import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { Worktree } from '../../../shared/worktree/types'
import { buildWorkspaceCleanupCandidate } from './workspace-cleanup-candidate'
import { createCleanupRepoReads } from './workspace-cleanup-companion-evidence'
import { createWorkspaceCleanupListing } from './workspace-cleanup-worktree-listing'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  WorkspaceCleanupGitEvidenceReuse,
  type WorkspaceCleanupGitEvidencePass
} from './workspace-cleanup-git-evidence-reuse'

const NOW = 1_800_000_000_000
const OLD = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const tempDirs: string[] = []
const POLICY = {
  source: 'global' as const,
  inactiveActionSupported: false,
  rules: {
    ...getDefaultWorkspaceCleanupRules(),
    botWorkspaces: { enabled: false },
    orchestrationWorkers: { enabled: true },
    keepWhen: 'any-local-files' as const
  }
}
const BASE_WT: Omit<Worktree, 'id' | 'repoId' | 'path' | 'head' | 'branch' | 'baseRef'> = {
  isBare: false,
  isMainWorktree: false,
  displayName: 'wt',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  createdAt: OLD - 60_000,
  lastActivityAt: OLD
}

function git(cwd: string, args: string[]): string {
  const {
    GIT_DIR: _,
    GIT_WORK_TREE: _w,
    GIT_INDEX_FILE: _i,
    GIT_COMMON_DIR: _c,
    ...base
  } = process.env
  const env = {
    ...base,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: 'pipe' }).trim()
}

function commitFile(cwd: string, name: string): string {
  writeFileSync(join(cwd, name), `${name}\n`)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-m', name])
  return git(cwd, ['rev-parse', 'HEAD'])
}

function createRepo(withRemote: boolean): { root: string; repo: Repo } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-paired-worker-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  git(root, ['init', '-b', 'main', repoPath])
  writeFileSync(join(repoPath, '.gitignore'), '.env\n')
  git(repoPath, ['add', '.gitignore'])
  git(repoPath, ['commit', '-m', 'init'])
  if (withRemote) {
    const bare = join(root, 'remote.git')
    git(root, ['init', '--bare', bare])
    git(repoPath, ['remote', 'add', 'origin', bare])
    git(repoPath, ['push', '-u', 'origin', 'main'])
  }
  return { root, repo: { id: 'r', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 } }
}

async function scan(
  repo: Repo,
  path: string,
  branch: string,
  head: string,
  opts: {
    baseRef?: string
    released?: boolean
    reuse?: WorkspaceCleanupGitEvidencePass
    coordinatorBranch?: string
    companion?: { repo: Repo; checkoutPath: string; baseRef?: string }
    prCache?: PRCacheView<PRInfo>
  } = {}
) {
  const { companion, prCache = {} } = opts
  const repos = companion ? [repo, companion.repo] : [repo]
  const taskFolderMembers =
    companion &&
    [{ repo, checkoutPath: path, baseRef: opts.baseRef }, companion].map(
      ({ repo: { id, path: sourcePath }, checkoutPath, baseRef }): TaskFolderMemberCheckout => ({
        memberId: id,
        displayName: id,
        kind: 'git',
        repoId: id,
        sourcePath,
        checkoutPath,
        relativePath: id,
        baseRef
      })
    )
  const worktree = {
    ...BASE_WT,
    id: `${repo.id}::${path}`,
    repoId: repo.id,
    path,
    head,
    branch,
    baseRef: opts.baseRef ?? 'origin/main',
    taskFolderMembers
  }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => repos,
    getRepoForHost: (id) => repos.find((candidate) => candidate.id === id),
    getSettings: () => ({})
  })
  const listing = createWorkspaceCleanupListing(store)
  const repoReads = createCleanupRepoReads(store, listing, prCache, opts.reuse)
  return buildWorkspaceCleanupCandidate({
    repo,
    worktree,
    lockedByGit: false,
    scannedAt: NOW,
    route: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID },
    prCache,
    skipGit: false,
    forceGitCheck: true,
    findAutomationRun: () => undefined,
    releasedWorker:
      opts.released === false ? undefined : { coordinatorBranch: opts.coordinatorBranch ?? null },
    repoReads,
    companions: await repoReads.companionsOf(worktree)
  })
}

const verdict = async (...args: Parameters<typeof scan>) =>
  evaluateWorkspaceCleanup(await scan(...args), POLICY, NOW)

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

describe('released orchestration worker remote-head cleanup invariants', () => {
  it('deletes released paired-server checkouts (branched and detached) with pushed commits while keeping unreleased, unpushed, ignored-file, and zero-remote checkouts', async () => {
    const { root, repo } = createRepo(true)
    const branched = join(root, 'wt-branched')
    git(repo.path, ['worktree', 'add', '--no-track', '-b', 'worker/1', branched, 'origin/main'])
    const branchedHead = commitFile(branched, 'a.txt')
    git(branched, ['push', 'origin', 'HEAD:refs/heads/worker/1'])
    expect(await verdict(repo, branched, 'refs/heads/worker/1', branchedHead)).toEqual({
      action: 'delete',
      reason: 'orchestration-worker'
    })

    const detached = join(root, 'wt-detached')
    git(repo.path, ['worktree', 'add', '--detach', detached, 'origin/main'])
    const detachedHead = commitFile(detached, 'b.txt')
    const unpushed = await scan(repo, detached, '', detachedHead)
    expect(unpushed.blockers).toContain('unpushed-commits')
    expect(evaluateWorkspaceCleanup(unpushed, POLICY, NOW)).toEqual({
      action: 'keep',
      cause: 'no-rule-matched'
    })

    git(detached, ['push', 'origin', 'HEAD:refs/heads/worker/detached'])
    expect(await verdict(repo, detached, '', detachedHead)).toEqual({
      action: 'delete',
      reason: 'orchestration-worker'
    })
    expect(await verdict(repo, detached, '', detachedHead, { released: false })).toEqual({
      action: 'keep',
      cause: 'no-rule-matched'
    })

    writeFileSync(join(detached, '.env'), 'SECRET=1\n')
    expect(await verdict(repo, detached, '', detachedHead)).toEqual({
      action: 'keep',
      cause: 'ignored-files',
      reason: 'orchestration-worker'
    })

    const { root: localRoot, repo: localRepo } = createRepo(false)
    const localWt = join(localRoot, 'wt-local')
    git(localRepo.path, ['worktree', 'add', '--detach', localWt, 'main'])
    const noRemote = await scan(localRepo, localWt, '', commitFile(localWt, 'c.txt'), {
      baseRef: 'main'
    })
    expect(noRemote.blockers).toContain('unpushed-commits')
    expect(evaluateWorkspaceCleanup(noRemote, POLICY, NOW)).toEqual({
      action: 'keep',
      cause: 'no-rule-matched'
    })
  })

  it('reuses cached headOnRemote while remote refs match and invalidates once the remote ref is deleted', async () => {
    const { root, repo } = createRepo(true)
    const wtPath = join(root, 'wt-reuse')
    git(repo.path, ['worktree', 'add', '--detach', wtPath, 'origin/main'])
    const head = commitFile(wtPath, 'work.txt')
    git(wtPath, ['push', 'origin', 'HEAD:refs/heads/worker/reuse'])
    const memo = new WorkspaceCleanupGitEvidenceReuse()
    const runPass = async () => {
      const pass = memo.beginPass({ reuse: true, now: NOW })
      const c = await scan(repo, wtPath, '', head, { reuse: pass })
      pass.commit([c.worktreeId])
      return c
    }

    expect((await runPass()).reasons).toContain('orchestration-worker')
    expect((await runPass()).reasons).toContain('orchestration-worker')
    git(repo.path, ['update-ref', '-d', 'refs/remotes/origin/worker/reuse'])
    const afterDelete = await runPass()
    expect(afterDelete.reasons).not.toContain('orchestration-worker')
    expect(afterDelete.blockers).toContain('unpushed-commits')
  })

  it('calls a multi-repo workspace merged only once every repo reached its own base branch', async () => {
    const [web, api] = [
      { id: 'web', baseRef: 'main' },
      { id: 'api', baseRef: 'develop' }
    ].map(({ id, baseRef }) => {
      const { root, repo } = createRepo(false)
      const checkoutPath = join(root, 'wt')
      git(repo.path, ['checkout', '-B', baseRef])
      commitFile(repo.path, `${baseRef}.txt`)
      git(repo.path, ['worktree', 'add', '-b', 'worker', checkoutPath, baseRef])
      return { repo: { ...repo, id }, checkoutPath, baseRef }
    })
    commitFile(api.checkoutPath, 'api.txt')
    git(api.repo.path, ['branch', 'coordinator', 'worker'])
    const scanBoth = (prCache?: PRCacheView<PRInfo>) => {
      const head = git(web.checkoutPath, ['rev-parse', 'HEAD'])
      return scan(web.repo, web.checkoutPath, 'refs/heads/worker', head, {
        baseRef: web.baseRef,
        coordinatorBranch: 'coordinator',
        companion: api,
        prCache
      })
    }
    const landingReasons = async (prCache?: PRCacheView<PRInfo>) =>
      (await scanBoth(prCache)).reasons.filter((reason) => reason !== 'inactive')
    const squashIntoBase = (repo: Repo) => {
      git(repo.path, ['merge', '--squash', 'worker'])
      git(repo.path, ['commit', '-m', 'squash'])
    }
    expect(await landingReasons()).toEqual(['orchestration-worker'])
    expect((await scanBoth()).git.merge?.anchorUnchanged).toBe(true)

    commitFile(web.checkoutPath, 'web.txt')
    squashIntoBase(web.repo)
    expect(await landingReasons()).toEqual(['orchestration-worker'])

    squashIntoBase(api.repo)
    expect(await landingReasons()).toEqual(['merged', 'orchestration-worker'])

    // Only the review tells a merge commit's branch, now 0 ahead, from an unchanged one.
    git(web.checkoutPath, ['reset', '--hard', 'main'])
    git(api.repo.path, ['merge', '--no-ff', '-m', 'merge', 'worker'])
    const mergedReview: PRInfo = {
      number: 7,
      title: 'api',
      state: 'merged',
      url: 'https://example.invalid/7',
      checksStatus: 'success',
      updatedAt: '',
      mergeable: 'UNKNOWN',
      headSha: git(api.checkoutPath, ['rev-parse', 'HEAD'])
    }
    expect(await landingReasons({ 'api::worker': { data: mergedReview } })).toEqual([
      'merged',
      'orchestration-worker'
    ])
  })
})
