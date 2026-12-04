import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceCleanupGitEvidence } from './workspace-cleanup-git-evidence'
import { WorkspaceCleanupGitEvidenceReuse } from './workspace-cleanup-git-evidence-reuse'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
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

it('reuses only a kept, unchanged row and re-reads after a removal verdict, HEAD or base move', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-reuse-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  commit(repoPath, 'base.txt')
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(repoPath, ['worktree', 'add', '-b', 'feature', worktreePath, 'main'])
  const repo: Repo = { id: 'r', path: repoPath, displayName: 'r', badgeColor: '', addedAt: 0 }
  let worktree: Worktree = {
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
  // Unlanded HEAD: only the protections in this evidence keep the row.
  const unlanded: WorkspaceCleanupGitEvidence = {
    clean: true,
    upstreamAhead: null,
    upstreamBehind: null,
    checkedAt: Date.now(),
    merge: { headInDefaultBranch: false, aheadOfDefault: 1 },
    atRiskLocalFiles: { count: 0, samplePaths: [], complete: true },
    blockers: ['unpushed-commits']
  }
  const readFresh = vi.fn(async () => unlanded)
  const memo = new WorkspaceCleanupGitEvidenceReuse()
  const runPass = async (options: { reuse?: boolean; kept?: boolean } = {}): Promise<void> => {
    const pass = memo.beginPass({ reuse: options.reuse ?? true, now: Date.now() })
    const repoRefs = createWorkspaceCleanupRepoRefs(repo)
    await pass.forRepo(repo, {}, repoRefs).read(worktree, null, readFresh)
    pass.commit(options.kept === false ? [] : [worktree.id])
  }

  await runPass()
  await runPass()
  expect(readFresh).toHaveBeenCalledTimes(1)

  // A would-remove verdict drops the row, so the next pass reads it fresh.
  await runPass({ kept: false })
  await runPass()
  expect(readFresh).toHaveBeenCalledTimes(2)

  // Startup and user-asked runs never reuse.
  await runPass({ reuse: false })
  expect(readFresh).toHaveBeenCalledTimes(3)

  worktree = { ...worktree, head: commit(worktreePath, 'more.txt') }
  await runPass()
  expect(readFresh).toHaveBeenCalledTimes(4)

  // A fetch that moves the base can land an unlanded HEAD.
  git(repoPath, ['update-ref', 'refs/remotes/origin/main', commit(repoPath, 'upstream.txt')])
  await runPass()
  expect(readFresh).toHaveBeenCalledTimes(5)

  await runPass()
  expect(readFresh).toHaveBeenCalledTimes(5)
})
