import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { assertBranchOwnsPushTarget } from '../../../git/remotes/worktree-push-target-ownership'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { ManagedWorktreeMetadataUpdates } from './managed-worktree-metadata-updates'

// A target left beside the new link makes the next desktop treat both as the old branch's and clear them.
it.each([
  [
    'drops the target of a branch left in a terminal since the last scan',
    'new',
    undefined,
    { linkedPR: 99 }
  ],
  ['keeps the target while its branch is checked out', 'old', 'old', { linkedPR: 99 }],
  [
    'added as a reference drops the target of the branch left',
    'new',
    undefined,
    {
      linkedItemsBase: [],
      linkedItems: [{ provider: 'github' as const, type: 'pr' as const, number: 99 }],
      linkedItemsSelectionChanged: false
    }
  ],
  [
    'by hand moves a target an older window named for the branch left',
    'new',
    'new',
    {
      linkedPR: 99,
      pushTarget: { remoteName: 'origin', branchName: 'theirs', localBranchName: 'old' }
    }
  ],
  [
    'created from the branch left saves it as that branch’s',
    'new',
    'old',
    {
      linkedPR: 99,
      createdReviewBranch: 'old',
      pushTarget: { remoteName: 'origin', branchName: 'old', localBranchName: 'old' }
    }
  ]
])('linking a review %s', async (_case, checkedOut, savedFor, request) => {
  const path = mkdtempSync(join(tmpdir(), 'orca-linked-review-'))
  try {
    execFileSync('git', ['init', '-q', '-b', checkedOut, path])
    const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
    execFileSync('git', ['-C', path, ...author, 'commit', '-q', '--allow-empty', '-m', 'first'])
    const id = `repo::${path}`
    const pushTarget = { remoteName: 'origin', branchName: 'old', localBranchName: 'old' }
    const rows: Record<string, WorktreeMeta> = {
      [id]: {
        ...WORKTREE_META_PERSISTED_DEFAULTS,
        instanceId: 'wt',
        hostId: 'local',
        displayName: 'wt',
        comment: '',
        isUnread: false,
        sortOrder: 0,
        lastActivityAt: 0,
        pushTarget
      }
    }
    const store = partialRuntimeStore({
      getRepos: () => [{ id: 'repo', path, displayName: 'repo', badgeColor: 'blue', addedAt: 1 }],
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (key) => rows[key],
      getWorktreeLineage: () => undefined,
      setWorktreeMeta: (target, updates) =>
        (rows[target.id] = mergeWorktreeMetaForWrite(rows[target.id], updates))
    })
    const git = { path, head: '', branch: 'refs/heads/old', isBare: false, isMainWorktree: false }
    const scanned = {
      ...rows[id],
      ...git,
      git,
      id,
      repoId: 'repo',
      hostId: 'local' as const,
      lineage: null,
      parentWorktreeId: null,
      childWorktreeIds: []
    }
    const updates = new ManagedWorktreeMetadataUpdates(
      {
        getStore: () => store,
        requireStore: () => store,
        resolveFolderWorkspace: () => null,
        resolveGitTarget: async () => ({ worktree: scanned, executionHostId: 'local' }),
        notifyFolderWorkspaceChanged: () => {}
      },
      {
        resolveWorktree: async () => scanned,
        resolveParent: async () => {
          throw new Error('unused')
        },
        validateParent: () => {},
        invalidateResolved: () => {},
        invalidateScan: () => {},
        notifyChanged: () => {},
        showWorktree: async () => scanned
      }
    )
    await updates.update(`id:${id}`, request, undefined)
    expect(rows[id]?.linkedPR).toBe(99)
    expect(rows[id]?.pushTarget?.localBranchName).toBe(savedFor)
    // Without it, a switch made while Orca is closed would push into this review.
    const owner = 'createdReviewBranch' in request ? request.createdReviewBranch : checkedOut
    expect(rows[id]?.reviewLinkBranch).toBe(owner)
    const savedTarget = rows[id]?.pushTarget
    if (savedTarget && savedFor !== checkedOut) {
      await expect(assertBranchOwnsPushTarget(path, savedTarget)).rejects.toThrow(/belongs to/)
    }
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
})
