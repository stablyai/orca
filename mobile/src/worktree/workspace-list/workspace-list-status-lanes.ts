import { prGroupOfPsLinkedPR } from '../../../../src/shared/sidebar-list/feed-facts/workspace-review-facts'
import type { WorkspaceStatusDefinition } from '../../../../src/shared/worktree/types'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey,
  withDefaultWorkspaceStatuses
} from '../../../../src/shared/workspace/status/workspace-statuses'
import {
  getPRLaneKey,
  PR_GROUP_ORDER,
  type PRGroupKey
} from '../../../../src/shared/workspace-view/workspace-pr-groups'
import type { Worktree } from './workspace-list-types'

function bucketBy<K>(rows: readonly Worktree[], keyOf: (w: Worktree) => K): Map<K, Worktree[]> {
  const buckets = new Map<K, Worktree[]>()
  for (const w of rows) {
    const key = keyOf(w)
    const list = buckets.get(key)
    if (list) {
      list.push(w)
    } else {
      buckets.set(key, [w])
    }
  }
  return buckets
}

export function workspaceStatusLanes(
  rows: readonly Worktree[],
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
): { key: string; status: WorkspaceStatusDefinition; items: Worktree[] }[] {
  const statuses = withDefaultWorkspaceStatuses(workspaceStatuses)
  const byStatus = bucketBy(rows, (w) => getWorkspaceStatus(w, statuses))
  return statuses.flatMap((status) => {
    const items = byStatus.get(status.id)
    return items?.length ? [{ key: getWorkspaceStatusGroupKey(status.id), status, items }] : []
  })
}

export function prStatusLanes(
  rows: readonly Worktree[]
): { key: string; group: PRGroupKey; items: Worktree[] }[] {
  const byGroup = bucketBy(rows, (w) => prGroupOfPsLinkedPR(w.linkedPR))
  return PR_GROUP_ORDER.flatMap((group) => {
    const items = byGroup.get(group)
    return items?.length ? [{ key: getPRLaneKey(group), group, items }] : []
  })
}
