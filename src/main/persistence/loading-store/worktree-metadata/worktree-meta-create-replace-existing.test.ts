import { expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import {
  CLEARED_HOSTED_REVIEW_LINK_UPDATES,
  CLEARED_HOSTED_REVIEW_SELECTION_UPDATES
} from '#shared/worktree/hosted-review/hosted-review-links'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { buildCreatedWorktreeMeta } from '../../../workspaces/creation/worktree-create-meta'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const githubTaskSource: TaskSourceContext = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'proj',
  hostId
}
const staleRow = mergeWorktreeMetaForWrite(undefined, {
  instanceId: 'old-instance',
  hostId,
  comment: 'stale note',
  isPinned: true,
  pushTarget: { remoteName: 'fork', branchName: 'stale-branch', remoteCreated: true },
  linkedPR: 77,
  linkedLinearIssue: 'ENG-1',
  linkedLinearIssueWorkspaceId: 'workspace-1',
  linkedWorkItem: {
    provider: 'github',
    type: 'issue',
    number: 42,
    title: 'Stale',
    url: 'https://github.com/o/r/issues/42'
  },
  linkedTaskSourceContext: githubTaskSource
})

function withoutMintedFields(meta: WorktreeMeta): Partial<WorktreeMeta> {
  const { instanceId: _instanceId, sortOrder: _sortOrder, ...rest } = meta
  return rest
}

it('keeps only what a create at a reused path supplies', () => {
  const create = {
    instanceId: 'new-instance',
    hostId,
    comment: 'fresh workspace',
    linkedItems: [
      { provider: 'github' as const, type: 'issue' as const, number: 9 },
      { provider: 'github' as const, type: 'pr' as const, number: 10 }
    ]
  }
  const reused = mergeWorktreeMetaForWrite(staleRow, { ...create, replaceExisting: true })
  expect(withoutMintedFields(reused)).toStrictEqual(
    withoutMintedFields(mergeWorktreeMetaForWrite(undefined, create))
  )
})

// Without the branch, a switch made while Orca is closed would push into this review.
it('remembers the branch of a review a create names only as an attachment', () => {
  const created = buildCreatedWorktreeMeta({
    request: { linkedItems: [{ provider: 'gitlab', type: 'mr', number: 12 }] },
    source: 'runtime',
    repo: { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: 'blue', addedAt: 1 },
    projectHostSetups: [],
    settings: { workspaceDir: '/workspaces', nestWorkspaces: true },
    createdAt: 1,
    taskFolder: null,
    baseRef: 'main',
    branchName: 'task',
    createdBranch: 'refs/heads/task',
    checkoutExistingBranch: false,
    pushTarget: undefined,
    sparseDirectories: [],
    sparsePresetId: undefined,
    displayName: {
      requested: undefined,
      kind: 'generated',
      fallback: { requestedName: 'task', sanitizedName: 'task' }
    },
    createdWithAgent: undefined
  })
  const saved = mergeWorktreeMetaForWrite(undefined, created)
  expect(saved.linkedGitLabMR).toBe(12)
  expect(saved.reviewLinkBranch).toBe('task')
})

it('keeps the row when lineage pruning rotates only the instance id', () => {
  const rotated = mergeWorktreeMetaForWrite(staleRow, { instanceId: 'pruned-instance' })
  expect(rotated.instanceId).toBe('pruned-instance')
  expect(withoutMintedFields(rotated)).toEqual(withoutMintedFields(staleRow))
})

// A reselected review gives Push its branch, so new commits land in the old pull request.
it('never reselects the review of a branch the workspace has left', () => {
  const oldReview: WorkspaceAttachment = { provider: 'github', type: 'pr', number: 12 }
  const newReview: WorkspaceAttachment = { provider: 'github', type: 'pr', number: 99 }
  const issue: WorkspaceAttachment = { provider: 'github', type: 'issue', number: 5 }
  const edit = (meta: WorktreeMeta, linkedItems: WorkspaceAttachment[]) =>
    mergeWorktreeMetaForWrite(meta, {
      linkedItemsBase: meta.linkedItems,
      linkedItems,
      linkedItemsSelectionChanged: false
    })
  const switched = mergeWorktreeMetaForWrite(
    mergeWorktreeMetaForWrite(undefined, { linkedPR: 12 }),
    CLEARED_HOSTED_REVIEW_LINK_UPDATES
  )
  expect(edit(switched, [oldReview, issue]).linkedPR).toBeNull()
  const relinked = edit(switched, [oldReview, newReview])
  expect(relinked.linkedPR).toBe(99)
  const pushTarget = { remoteName: 'origin', branchName: 'new-review' }
  const unlinked = edit({ ...relinked, pushTarget }, [oldReview])
  expect(unlinked.linkedPR).toBeNull()
  expect(unlinked.pushTarget).toBeUndefined()
})

// A target left from the previous review sends the next push into that pull request.
it.each([
  ['drops', 'another pull request', { linkedPR: 99 }, undefined],
  ['drops', 'no pull request', { linkedPR: null }, undefined],
  ['drops', 'a review on another provider', { linkedGitLabMR: 12 }, undefined],
  ['keeps', 'the same pull request', { linkedPR: 12 }, 'old-review'],
  ['keeps', 'an issue beside the pull request', { linkedIssue: 5 }, 'old-review'],
  ['keeps', 'a branch switch', CLEARED_HOSTED_REVIEW_SELECTION_UPDATES, 'old-review'],
  [
    'replaces',
    'another pull request and its target',
    { linkedPR: 99, pushTarget: { remoteName: 'origin', branchName: 'new-review' } },
    'new-review'
  ]
])('%s the saved push target on a write naming %s', (_verb, _case, updates, branchName) => {
  const linked = mergeWorktreeMetaForWrite(undefined, {
    linkedPR: 12,
    pushTarget: { remoteName: 'origin', branchName: 'old-review' }
  })
  expect(mergeWorktreeMetaForWrite(linked, updates).pushTarget?.branchName).toBe(branchName)
})
