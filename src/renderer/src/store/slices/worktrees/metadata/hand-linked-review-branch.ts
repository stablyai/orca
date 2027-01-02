import { getRuntimeGitHistory } from '@/runtime/source-control/git/runtime-git-status-client'
import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getSshTargetIdForExecutionHost } from '#shared/execution-host/execution-host'
import { GIT_CURRENT_REF_CAPABILITY } from '#shared/source-control/runtime/git-graph-capabilities'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import {
  getWorkspaceAttachmentKey,
  matchesWorkspaceAttachmentIdentity
} from '#shared/workspace-attachments/workspace-attachment-normalization'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceAttachment, Worktree } from '#shared/worktree/types'
import type { AppStoreGet } from '../../../types'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { hostRouteForWorktreeOwner } from '../listing/worktree-owner-target'

const GIT_ANSWER_LIMIT_MS = 1_000

export function linksReviewByHand(
  row: Worktree,
  edit: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
): boolean {
  const base = edit.linkedItemsBase ?? []
  const known = new Set(base.map(getWorkspaceAttachmentKey))
  const isNew = (item: WorkspaceAttachment) =>
    !known.has(getWorkspaceAttachmentKey(item)) &&
    !base.some((old) => matchesWorkspaceAttachmentIdentity(item, old))
  const added = edit.linkedItems?.some((item) => item.type !== 'issue' && isNew(item))
  return added || linksNewHostedReview(edit, row)
}

/** Git's branch, which a terminal checkout reaches before the window; undefined when Git names none in time. */
export async function showCheckedOutBranch(
  get: AppStoreGet,
  row: Worktree,
  hostId: Worktree['hostId']
): Promise<string | undefined> {
  const stop = new AbortController()
  const readCurrentRef = async () => {
    const { target, at } = hostRouteForWorktreeOwner(get(), row.id, hostId)
    if (target.kind === 'environment') {
      const wanted = [GIT_CURRENT_REF_CAPABILITY]
      const id = target.environmentId
      if (!(await runtimeEnvironmentSupportsCapabilities(id, wanted, undefined, wanted))[0]) {
        return undefined
      }
    }
    const connectionId = getSshTargetIdForExecutionHost(at) ?? undefined
    const context = { target, worktreeId: row.id, worktreePath: row.path, connectionId }
    const options = { limit: 1, currentRefBefore: Date.now() + GIT_ANSWER_LIMIT_MS }
    return (await getRuntimeGitHistory(context, options, stop.signal)).currentRef
  }
  const checkedOut = await withTimeout(readCurrentRef(), GIT_ANSWER_LIMIT_MS, undefined)
  stop.abort()
  if (checkedOut?.category !== 'branches') {
    return undefined
  }
  const shown = findKnownWorktreeById(get(), row.id, hostId)
  const unchanged = shown?.branch === row.branch && shown.instanceId === row.instanceId
  if (unchanged && shown.branch !== checkedOut.id) {
    const identity = { branch: checkedOut.id, head: checkedOut.revision }
    get().updateWorktreeGitIdentity(row.id, identity, hostId ?? null)
  }
  return checkedOut.name
}
