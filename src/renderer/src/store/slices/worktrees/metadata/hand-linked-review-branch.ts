import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import { matchesWorkspaceAttachmentIdentity } from '#shared/workspace-attachments/workspace-attachment-normalization'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import type { AppStoreGet } from '../../../types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { hostRouteForWorktreeOwner } from '../listing/worktree-owner-target'

const GIT_ANSWER_LIMIT_MS = 1_000

/** Read from the edit alone, so a comment, pin or issue costs nothing here. */
export function linksReviewByHand(
  row: Worktree,
  edit: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
): boolean {
  const added = edit.linkedItems?.find(
    (item) =>
      item.type !== 'issue' &&
      !edit.linkedItemsBase?.some((base) => matchesWorkspaceAttachmentIdentity(item, base))
  )
  return added !== undefined || linksNewHostedReview(edit, row)
}

/** Git's branch, which a terminal checkout reaches before the window; undefined when Git names none in time. */
export async function showCheckedOutBranch(
  get: AppStoreGet,
  row: Worktree,
  hostId: ExecutionHostId | undefined
): Promise<string | undefined> {
  const readCurrentRef = async () => {
    const { target, at } = hostRouteForWorktreeOwner(get(), row.id, hostId)
    const connectionId = getSshTargetIdForExecutionHost(at) ?? undefined
    const context = { target, worktreeId: row.id, worktreePath: row.path, connectionId }
    const currentRefBefore = Date.now() + GIT_ANSWER_LIMIT_MS
    return (await getRuntimeGitHistory(context, { limit: 1, currentRefBefore })).currentRef
  }
  const checkedOut = await withTimeout(readCurrentRef(), GIT_ANSWER_LIMIT_MS, undefined)
  if (checkedOut?.category !== 'branches') {
    return undefined
  }
  const shown = findKnownWorktreeById(get(), row.id, hostId)
  const unchanged = shown?.branch === row.branch && shown.instanceId === row.instanceId
  if (unchanged && shown.branch !== checkedOut.id) {
    const identity = { branch: checkedOut.id, head: checkedOut.revision }
    get().updateWorktreeGitIdentity(row.id, identity, hostId ?? null)
  }
  return checkedOut.id
}
