import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { GIT_CURRENT_REF_CAPABILITY } from '#shared/source-control/runtime/git-graph-capabilities'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import { matchesWorkspaceAttachmentIdentity } from '#shared/workspace-attachments/workspace-attachment-normalization'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceAttachment, Worktree } from '#shared/worktree/types'
import type { AppStoreGet } from '../../../types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { hostRouteForWorktreeOwner } from '../listing/worktree-owner-target'

const GIT_ANSWER_LIMIT_MS = 1_000

/** Read from the edit alone, so a comment, pin or issue costs nothing here. */
export function linksReviewByHand(
  row: Worktree,
  edit: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
): boolean {
  const before = Map.groupBy(edit.linkedItemsBase ?? [], ({ number }) => number)
  const isNew = (item: WorkspaceAttachment) =>
    !before.get(item.number)?.some((base) => matchesWorkspaceAttachmentIdentity(item, base))
  const added = edit.linkedItems?.some((item) => item.type !== 'issue' && isNew(item))
  return added || linksNewHostedReview(edit, row)
}

/** Git's branch, which a terminal checkout reaches before the window. When Git names none in time,
 *  null leaves it to the paired computer and undefined means the branch shown. */
export async function showCheckedOutBranch(
  get: AppStoreGet,
  row: Worktree,
  hostId: ExecutionHostId | undefined
): Promise<string | null | undefined> {
  const stop = new AbortController()
  let hostReadsItsOwn = false
  const readCurrentRef = async () => {
    const { target, at } = hostRouteForWorktreeOwner(get(), row.id, hostId)
    if (target.kind === 'environment') {
      await assertRuntimeEnvironmentCapability(target.environmentId, GIT_CURRENT_REF_CAPABILITY, '')
      hostReadsItsOwn = true
    }
    const connectionId = getSshTargetIdForExecutionHost(at) ?? undefined
    const context = { target, worktreeId: row.id, worktreePath: row.path, connectionId }
    const options = { limit: 1, currentRefBefore: Date.now() + GIT_ANSWER_LIMIT_MS }
    return (await getRuntimeGitHistory(context, options, stop.signal)).currentRef
  }
  const checkedOut = await withTimeout(readCurrentRef(), GIT_ANSWER_LIMIT_MS, undefined)
  stop.abort()
  if (checkedOut?.category !== 'branches') {
    return hostReadsItsOwn ? null : undefined
  }
  const shown = findKnownWorktreeById(get(), row.id, hostId)
  const unchanged = shown?.branch === row.branch && shown.instanceId === row.instanceId
  if (unchanged && shown.branch !== checkedOut.id) {
    const identity = { branch: checkedOut.id, head: checkedOut.revision }
    get().updateWorktreeGitIdentity(row.id, identity, hostId ?? null)
  }
  return checkedOut.name
}
