import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { RuntimeWorktreeMetaUpdates } from '../listing/worktree-slice-types'
import type { HostedReviewLinkKey } from '../../../../../../shared/worktree/hosted-review/hosted-review-links'

export function getHostedReviewLinkForMetaRefresh(
  updates: Partial<WorktreeMeta>,
  existingWorktree: Worktree | undefined,
  key: HostedReviewLinkKey
): number | null {
  return Object.hasOwn(updates, key) ? (updates[key] ?? null) : (existingWorktree?.[key] ?? null)
}

export function hasExplicitPushTargetClear(updates: Partial<WorktreeMeta>): boolean {
  return Object.hasOwn(updates, 'pushTarget') && updates.pushTarget === undefined
}

/** JSON drops undefined, so a cleared push target or base branch crosses the wire as null. */
export function encodeMetaClearsForRuntimeRpc(
  updates: Partial<WorktreeMeta>
): RuntimeWorktreeMetaUpdates {
  return {
    ...updates,
    ...(hasExplicitPushTargetClear(updates) ? { pushTarget: null } : {}),
    ...(Object.hasOwn(updates, 'baseRef') && updates.baseRef === undefined ? { baseRef: null } : {})
  }
}
