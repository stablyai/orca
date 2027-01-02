import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GitHistoryItemRef } from '#shared/git/history/git-history-types'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import {
  CLEARED_HOSTED_REVIEW_SELECTION_UPDATES,
  linksNewHostedReview
} from '#shared/worktree/hosted-review/hosted-review-links'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import type { AppState, AppStoreGet } from '../../../types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { hostRouteForWorktreeOwner } from '../listing/worktree-owner-target'

const GIT_ANSWER_LIMIT_MS = 1_000

export function linksReviewByHand(
  row: Worktree,
  mutation: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
): boolean {
  // The review shown may be the previous branch's, which must not hide the one being linked.
  const unlinked = { ...row, ...CLEARED_HOSTED_REVIEW_SELECTION_UPDATES }
  return linksNewHostedReview(normalizeWorkspaceAttachmentUpdate(unlinked, mutation), row)
}

/** The branch a review is being linked on: Git's, which a terminal checkout reaches first, else the one shown. */
export async function showCheckedOutBranch(
  get: AppStoreGet,
  row: Worktree,
  hostId: ExecutionHostId | undefined
): Promise<string> {
  const checkedOut = await withTimeout(
    readCheckedOutRef(get(), row, hostId),
    GIT_ANSWER_LIMIT_MS,
    undefined
  )
  if (checkedOut?.category !== 'branches') {
    return row.branch
  }
  const shown = findKnownWorktreeById(get(), row.id, hostId)?.branch
  if (shown === row.branch && shown !== checkedOut.id) {
    const identity = { branch: checkedOut.id, head: checkedOut.revision }
    get().updateWorktreeGitIdentity(row.id, identity, hostId ?? null)
  }
  return checkedOut.id
}

async function readCheckedOutRef(
  state: AppState,
  { id, path }: Worktree,
  hostId: ExecutionHostId | undefined
): Promise<GitHistoryItemRef | undefined> {
  const { target, at } = hostRouteForWorktreeOwner(state, id, hostId)
  const connectionId = getSshTargetIdForExecutionHost(at) ?? undefined
  const context = { target, worktreeId: id, worktreePath: path, connectionId }
  return (await getRuntimeGitHistory(context, { limit: 1 })).currentRef
}
