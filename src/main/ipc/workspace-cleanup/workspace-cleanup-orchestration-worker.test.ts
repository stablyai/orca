import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  evaluateWorkspaceCleanup,
  WORKSPACE_CLEANUP_RULE_GRACE_MS
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { Worktree } from '../../../shared/worktree/types'
import { buildWorkspaceCleanupCandidate } from './workspace-cleanup-candidate'
import { WorkspaceCleanupGitEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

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

function scan(
  repo: Repo,
  path: string,
  branch: string,
  head: string,
  opts: {
    baseRef?: string
    released?: boolean
    reuse?: ReturnType<ReturnType<WorkspaceCleanupGitEvidenceReuse['beginPass']>['forRepo']>
  } = {}
) {
  return buildWorkspaceCleanupCandidate({
    repo,
    worktree: {
      ...BASE_WT,
      id: `${repo.id}::${path}`,
      repoId: repo.id,
      path,
      head,
      branch,
      baseRef: opts.baseRef ?? 'origin/main'
    },
    lockedByGit: false,
    scannedAt: NOW,
    route: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID },
    prCache: {},
    skipGit: false,
    forceGitCheck: true,
    findAutomationRun: () => undefined,
    releasedWorker: opts.released === false ? undefined : { coordinatorBranch: null },
    repoRefs: createWorkspaceCleanupRepoRefs(repo),
    gitEvidenceReuse: opts.reuse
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
      const c = await scan(repo, wtPath, '', head, {
        reuse: pass.forRepo(repo, {}, createWorkspaceCleanupRepoRefs(repo))
      })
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
})
