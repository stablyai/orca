import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { maybePruneReviewHeadRefsAfterWorktreeDelete } from './worktree-review-head-prune'

type PruneStore = Parameters<typeof maybePruneReviewHeadRefsAfterWorktreeDelete>[0]

const REF = 'refs/orca/pull/origin-abc/42'
const tempRoots: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

async function repoWithReviewRef(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-review-head-prune-'))
  tempRoots.push(root)
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test User'])
  git(root, ['config', 'commit.gpgSign', 'false'])
  git(root, ['commit', '-q', '--allow-empty', '-m', 'base'])
  git(root, ['update-ref', REF, 'HEAD'])
  return root
}

function storeFor(
  repoPath: string,
  remaining: Record<string, { linkedPR: number }>,
  connectionId?: string
): PruneStore {
  return {
    getRepo: () => ({
      id: 'repo-1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 0,
      connectionId
    }),
    getAllWorktreeMeta: () => remaining
  }
}

function reviewRefs(repoPath: string): string {
  return git(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/orca/']).trim()
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('maybePruneReviewHeadRefsAfterWorktreeDelete', () => {
  it('drops the ref once the last linked worktree is gone', async () => {
    const repo = await repoWithReviewRef()

    await maybePruneReviewHeadRefsAfterWorktreeDelete(storeFor(repo, {}), 'repo-1::/tmp/a', {
      linkedPR: 42
    })

    expect(reviewRefs(repo)).toBe('')
  })

  it('keeps the ref while another worktree links the same review', async () => {
    const repo = await repoWithReviewRef()
    const store = storeFor(repo, { 'repo-1::/tmp/b': { linkedPR: 42 } })

    await maybePruneReviewHeadRefsAfterWorktreeDelete(store, 'repo-1::/tmp/a', { linkedPR: 42 })

    expect(reviewRefs(repo)).toBe(REF)
  })

  it('never runs local git for a repo on a remote host', async () => {
    const repo = await repoWithReviewRef()
    const store = storeFor(repo, {}, 'ssh-1')

    await maybePruneReviewHeadRefsAfterWorktreeDelete(store, 'repo-1::/tmp/a', { linkedPR: 42 })

    expect(reviewRefs(repo)).toBe(REF)
  })
})
