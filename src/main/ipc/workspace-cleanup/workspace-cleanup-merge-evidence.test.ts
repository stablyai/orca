import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { getWorkspaceCleanupMergeReasons } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { Worktree } from '../../../shared/worktree/types'
import { WorkspaceCleanupEvidenceRowSchema } from './workspace-cleanup-evidence-entry'
import { hasBranchReflogCommittedWork } from './workspace-cleanup-branch-reflog'
import {
  createWorkspaceCleanupRepoRefs,
  readWorkspaceCleanupMergeEvidence
} from './workspace-cleanup-merge-evidence'

const tempDirs: string[] = []

function git(cwd: string, args: string[]): string {
  const {
    GIT_DIR: _,
    GIT_WORK_TREE: _w,
    GIT_INDEX_FILE: _i,
    GIT_COMMON_DIR: _c,
    ...base
  } = process.env
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...base,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    },
    stdio: 'pipe'
  }).trim()
}

function createRepoWithWorktree(branchName: string): {
  root: string
  repoPath: string
  wtPath: string
  repo: Repo
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-ff-merge-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const wtPath = join(root, 'wt')
  git(root, ['init', '-b', 'main', repoPath])
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', branchName, wtPath, 'main'])
  const repo: Repo = {
    id: 'r1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '#737373',
    addedAt: 0
  }
  return { root, repoPath, wtPath, repo }
}

function makeWorktree(repo: Repo, wtPath: string, branchName: string): Worktree {
  const head = git(wtPath, ['rev-parse', 'HEAD'])
  return {
    id: `${repo.id}::${wtPath}`,
    repoId: repo.id,
    path: wtPath,
    head,
    branch: `refs/heads/${branchName}`,
    baseRef: 'main',
    isBare: false,
    isMainWorktree: false,
    displayName: branchName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    createdAt: 0,
    lastActivityAt: 0
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('hasBranchReflogCommittedWork', () => {
  const baseOid = '1'.repeat(40)
  const commitOid = '2'.repeat(40)
  const rebasedOid = '3'.repeat(40)

  it('returns true for committed work landed via commit, rebase finish, pull ff, or branch rename', () => {
    expect(
      hasBranchReflogCommittedWork(
        [`${commitOid}\0commit: feat`, `${baseOid}\0branch: Created from main`].join('\n'),
        commitOid
      )
    ).toBe(true)

    expect(
      hasBranchReflogCommittedWork(
        [
          `${rebasedOid}\0rebase (finish): refs/heads/feat onto ${baseOid}`,
          `${commitOid}\0commit: feat`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        rebasedOid
      )
    ).toBe(true)

    expect(
      hasBranchReflogCommittedWork(
        [
          `${rebasedOid}\0pull . main: Fast-forward`,
          `${commitOid}\0commit: feat`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        rebasedOid
      )
    ).toBe(true)

    expect(
      hasBranchReflogCommittedWork(
        [
          `${commitOid}\0Branch: renamed refs/heads/feat to refs/heads/renamed`,
          `${commitOid}\0commit: feat`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        commitOid
      )
    ).toBe(true)
  })

  it('returns false for fresh, reset-only, or reset-discarded (even after later merge) branches', () => {
    expect(hasBranchReflogCommittedWork(`${baseOid}\0branch: Created from main`, baseOid)).toBe(
      false
    )
    expect(
      hasBranchReflogCommittedWork(
        [`${rebasedOid}\0reset: moving to main`, `${baseOid}\0branch: Created from main`].join(
          '\n'
        ),
        rebasedOid
      )
    ).toBe(false)
    expect(
      hasBranchReflogCommittedWork(
        [
          `${rebasedOid}\0reset: moving to main`,
          `${commitOid}\0commit: discarded wip`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        rebasedOid
      )
    ).toBe(false)
    expect(
      hasBranchReflogCommittedWork(
        [
          `${rebasedOid}\0merge main: Fast-forward`,
          `${'4'.repeat(40)}\0reset: moving to main`,
          `${commitOid}\0commit: discarded wip`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        rebasedOid
      )
    ).toBe(false)
    expect(
      hasBranchReflogCommittedWork(
        [
          `${baseOid}\0reset: moving to HEAD~1`,
          `${commitOid}\0commit: reverted wip`,
          `${baseOid}\0branch: Created from main`
        ].join('\n'),
        baseOid
      )
    ).toBe(false)
  })
})

describe('readWorkspaceCleanupMergeEvidence fast-forward detection', () => {
  it('classifies a fresh worktree at main as unchanged', async () => {
    const { repo, wtPath } = createRepoWithWorktree('feat/fresh')
    const evidence = await readWorkspaceCleanupMergeEvidence(
      makeWorktree(repo, wtPath, 'feat/fresh'),
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence).toEqual({
      headInDefaultBranch: true,
      aheadOfDefault: 0
    })
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['unchanged'])
  })

  it('classifies a fast-forward merged branch without a PR as merged', async () => {
    const { repo, repoPath, wtPath } = createRepoWithWorktree('feat/ff')
    writeFileSync(join(wtPath, 'feature.txt'), 'hello\n')
    git(wtPath, ['add', 'feature.txt'])
    git(wtPath, ['commit', '-m', 'add feature'])
    git(repoPath, ['merge', '--ff-only', 'feat/ff'])

    const evidence = await readWorkspaceCleanupMergeEvidence(
      makeWorktree(repo, wtPath, 'feat/ff'),
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence).toEqual({
      headInDefaultBranch: true,
      aheadOfDefault: 0,
      branchHadCommittedWork: true
    })
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['merged'])

    // Ensure persisted evidence entry schema accepts branchHadCommittedWork.
    const parsed = WorkspaceCleanupEvidenceRowSchema.safeParse({
      id: `${repo.id}::${wtPath}`,
      servedAt: 1000,
      entry: {
        keys: { local: 'l', review: 'r', drift: 'd', remotes: 'rem' },
        landed: true,
        readRemotes: false,
        local: {
          clean: true,
          upstreamAhead: null,
          upstreamBehind: null,
          checkedAt: 1000,
          dirtyFileCount: 0,
          atRiskLocalFiles: { count: 0, samplePaths: [], complete: true },
          branch: 'feat/ff'
        },
        refs: {
          merge: evidence,
          unpushed: null
        }
      }
    })
    expect(parsed.success).toBe(true)
  })

  it('classifies a rebased and fast-forward merged branch without a PR as merged', async () => {
    const { repo, repoPath, wtPath } = createRepoWithWorktree('feat/rebase-ff')
    writeFileSync(join(wtPath, 'feature.txt'), 'hello\n')
    git(wtPath, ['add', 'feature.txt'])
    git(wtPath, ['commit', '-m', 'add feature'])

    writeFileSync(join(repoPath, 'main.txt'), 'main\n')
    git(repoPath, ['add', 'main.txt'])
    git(repoPath, ['commit', '-m', 'advance main'])

    git(wtPath, ['rebase', 'main'])
    git(repoPath, ['merge', '--ff-only', 'feat/rebase-ff'])

    const evidence = await readWorkspaceCleanupMergeEvidence(
      makeWorktree(repo, wtPath, 'feat/rebase-ff'),
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.branchHadCommittedWork).toBe(true)
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['merged'])
  })

  it('keeps a branch fast-forwarded only via git reset --hard main as unchanged', async () => {
    const { repo, repoPath, wtPath } = createRepoWithWorktree('feat/reset-only')
    writeFileSync(join(wtPath, 'wip.txt'), 'wip\n')
    git(wtPath, ['add', 'wip.txt'])
    git(wtPath, ['commit', '-m', 'discarded wip'])

    writeFileSync(join(repoPath, 'main.txt'), 'main\n')
    git(repoPath, ['add', 'main.txt'])
    git(repoPath, ['commit', '-m', 'advance main'])

    git(wtPath, ['reset', '--hard', 'main'])

    const evidence = await readWorkspaceCleanupMergeEvidence(
      makeWorktree(repo, wtPath, 'feat/reset-only'),
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence).toEqual({
      headInDefaultBranch: true,
      aheadOfDefault: 0
    })
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['unchanged'])
  })
})
