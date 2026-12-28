import { getLogicalRepoOrderRankById } from '../../../../../../shared/sidebar-list/sections/project-section-order'
import { getEffectiveProjectGroupManualRank } from '#shared/project/groups/project-groups'
import {
  applyAllRepoInsertAt,
  getProjectHeaderDragBucketKey,
  getProjectGroupOrderForSidebarDrop,
  mapSidebarRepoDropIndexToAllRepoInsertAt
} from './project-header-drop'
import type {
  ProjectHeaderDragSession,
  UseRepoHeaderDragArgs
} from './project-header-drag-contract'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import type { ProjectHeaderCrossGroupDrop } from './project-header-cross-group-drop'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { planRootInsertion, type RootProjectHeaderDrag } from './root-project-header-drop'
import { mapSidebarDropIndexToSiblingInsertIndex } from './sibling-insert-index'

export function planGroupedInsertion(
  siblings: readonly Repo[],
  dropIndex: number,
  repoOrderRankById: ReadonlyMap<string, number>,
  dragged: Repo,
  groupId: string | null,
  members: Iterable<Repo>
) {
  const order = getProjectGroupOrderForSidebarDrop({ siblings, dropIndex, repoOrderRankById })
  if (order !== null || !groupId) {
    return { order: order ?? dropIndex }
  }
  // Only the insertion anchor comes from the filtered list. Preserve every
  // other member's position, including hidden rows with the same manual rank.
  const byId = new Map<string, Repo>()
  for (const repo of members) {
    if (repo.id !== dragged.id) {
      byId.set(repo.id, repo)
    }
  }
  const rank = (repo: Repo) => getEffectiveProjectGroupManualRank(repo, repoOrderRankById)
  const ordered = [...byId.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (repoOrderRankById.get(a.id) ?? Infinity) - (repoOrderRankById.get(b.id) ?? Infinity)
  )
  const visible = [...new Set(siblings.map((repo) => repo.id))].filter((id) => byId.has(id))
  const visibleIds = new Set(visible)
  let cursor = 0
  const keys = ordered.map((repo) => (visibleIds.has(repo.id) ? visible[cursor++] : repo.id))
  const anchor = siblings[dropIndex]?.id
  const index = keys.indexOf(anchor)
  const insertion = index === -1 ? keys.length : index
  return {
    order: insertion,
    rebalance: {
      destinationGroupId: groupId,
      visibleKeys: keys,
      draggedKey: dragged.id,
      dropIndex: insertion
    }
  }
}

export function commitProjectHeaderDragDrop(
  args: RootProjectHeaderDrag & {
    session: ProjectHeaderDragSession
    sidebarDropIndex: number
    targetBucketKey: string
    rootAnchor: ProjectHeaderCrossGroupDrop['rootAnchor']
    projectGroups: readonly ProjectGroup[]
    orderedRepoIds: readonly string[]
    liveRepos: readonly Repo[]
    usesProjectGroupOrdering: boolean
    onCommitRepoOrder: (orderedIds: string[]) => void
    onCommitProjectGroupOrder: UseRepoHeaderDragArgs['onCommitProjectGroupOrder']
  }
): void {
  const draggedRepo = args.liveRepos.find((repo) => isSameRepoRow(repo, args.session.repo))
  // Why: a group change mid-drag (another window or client) moved the row out of this bucket.
  if (!draggedRepo || getProjectHeaderDragBucketKey(draggedRepo) !== args.session.bucketKey) {
    return
  }
  if (args.targetBucketKey !== args.session.bucketKey) {
    if (!args.usesProjectGroupOrdering) {
      return
    }
    if (args.rootAnchor) {
      const plan = planRootInsertion(
        args.liveRepos,
        args.projectGroups,
        args.rootAnchor,
        draggedRepo.id
      )
      if (plan) {
        args.onCommitProjectGroupOrder(draggedRepo, null, plan.rank, plan.rebalance)
      }
      return
    }
    const targetGroupId = args.targetBucketKey.startsWith('group:')
      ? args.targetBucketKey.slice('group:'.length)
      : null
    const targetIds = args.session.sidebarRepoHeaderIdsByBucket.get(args.targetBucketKey) ?? []
    const repoOrderRankById = getLogicalRepoOrderRankById(args.orderedRepoIds)
    const members = args.liveRepos.filter(
      (repo) => getProjectHeaderDragBucketKey(repo) === args.targetBucketKey
    )
    const byId = new Map(members.map((repo) => [repo.id, repo]))
    const siblings =
      targetIds.length > 0
        ? targetIds.map((id) => byId.get(id)).filter((repo): repo is Repo => repo !== undefined)
        : members.sort(
            (left, right) =>
              getEffectiveProjectGroupManualRank(left, repoOrderRankById) -
              getEffectiveProjectGroupManualRank(right, repoOrderRankById)
          )
    const plan = planGroupedInsertion(
      siblings,
      Math.max(0, Math.min(args.sidebarDropIndex, siblings.length)),
      repoOrderRankById,
      draggedRepo,
      targetGroupId,
      members
    )
    args.onCommitProjectGroupOrder(draggedRepo, targetGroupId, plan.order, plan.rebalance)
    return
  }
  if (args.session.rootProjectHeaderKeys) {
    args.onCommitRootProjectOrder?.(
      args.session.rootProjectHeaderKeys,
      `repo:${args.session.repo.id}`,
      args.sidebarDropIndex
    )
    return
  }

  const sidebarRepoHeaderIds = args.session.sidebarRepoHeaderIds
  const sourceIndex = sidebarRepoHeaderIds.indexOf(draggedRepo.id)
  // Both slots beside the dragged header are no-ops; do not compact paired-host occurrences.
  if (
    sourceIndex === -1 ||
    args.sidebarDropIndex === sourceIndex ||
    args.sidebarDropIndex === sourceIndex + 1
  ) {
    return
  }

  if (args.usesProjectGroupOrdering) {
    const inGroup = new Map(
      args.liveRepos
        .filter((repo) => getProjectHeaderDragBucketKey(repo) === args.session.bucketKey)
        .map((repo) => [repo.id, repo])
    )
    const siblings = sidebarRepoHeaderIds
      .filter((repoId) => repoId !== draggedRepo.id)
      .map((repoId) => inGroup.get(repoId))
      .filter((repo): repo is Repo => repo !== undefined)
    const siblingDropIndex = mapSidebarDropIndexToSiblingInsertIndex({
      sidebarDropIndex: args.sidebarDropIndex,
      sourceIndex,
      siblingCount: siblings.length
    })
    // The original source slot is capped by the shorter sibling list after removing the dragged item.
    const sourceIndexInSiblings = Math.min(sourceIndex, siblings.length)
    if (siblingDropIndex === sourceIndexInSiblings) {
      return
    }
    const repoOrderRankById = getLogicalRepoOrderRankById(args.orderedRepoIds)
    const plan = planGroupedInsertion(
      siblings,
      siblingDropIndex,
      repoOrderRankById,
      draggedRepo,
      draggedRepo.projectGroupId ?? null,
      inGroup.values()
    )
    args.onCommitProjectGroupOrder(
      draggedRepo,
      draggedRepo.projectGroupId ?? null,
      plan.order,
      plan.rebalance
    )
    return
  }

  const insertAt = mapSidebarRepoDropIndexToAllRepoInsertAt(
    args.sidebarDropIndex,
    sidebarRepoHeaderIds,
    args.orderedRepoIds
  )
  const next = applyAllRepoInsertAt(args.orderedRepoIds, draggedRepo.id, insertAt)
  if (!next) {
    return
  }
  args.onCommitRepoOrder(next)
}
