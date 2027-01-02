import { getLogicalRepoOrderRankById } from '#shared/sidebar-list/sections/project-section-order'
import type { Repo } from '#shared/repository/repo-types'
import { getEffectiveProjectGroupManualRank } from '#shared/project/groups/project-groups'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import type { RenderRow } from '../listing/render-row'
import {
  computeProjectHeaderDropPreview,
  getProjectGroupOrderForSidebarDrop,
  measureProjectHeaderDragRects
} from './project-header-drop'
import type { ProjectHeaderDragSession, RepoDragState } from './project-header-drag-contract'
import {
  findSidebarRowAtContentY,
  getProjectGroupHeaderRowIndex,
  measureProjectGroupDropRegion,
  measureTopLevelDropFeedback,
  type SidebarDropRegion,
  getRootOrderDropForUngroupedEntry,
  getRootProjectHeaderKeysForHost,
  resolveProjectGroupDrop
} from './project-group-drop-target'
import { measureRootProjectHeaderDragRects } from './root-project-header-drop'

export type ProjectHeaderGroupMove = {
  rows: readonly RenderRow[]
  ancestorsByRowIndex: readonly (readonly string[])[]
  hostIdByRowIndex: readonly (string | undefined)[]
  sidebarRepoHeaderIdsByBucket: ReadonlyMap<string, readonly string[]>
  /** Reads the live catalog, so a commit re-checks a group deleted between hover and drop. */
  canDropInto: (repo: Repo, groupId: string) => boolean
  /** Moves every twin together; an ungroup with a root order also places the project there. */
  onCommitMove: (
    twins: readonly Repo[],
    target: {
      groupId: string | null
      order?: number
      rootOrder?: { visibleKeys: string[]; dropIndex: number } | null
    }
  ) => void
}

export type ProjectHeaderDrop =
  | { kind: 'reorder'; dropIndex: number }
  | { kind: 'into-group'; groupId: string; dropIndex: number | null }
  | { kind: 'to-root'; dropIndex: number | null; rootKeys?: readonly string[] }

export type ProjectHeaderDropResult = {
  drop: ProjectHeaderDrop | null
  dropIndicatorY: number | null
  /** The group a drop joins, lit as one region so its extent shows even with its header off screen. */
  dropRegion?: SidebarDropRegion | null
  /** Render row of the joined group's header, so only that occurrence lights up. */
  dropTargetHeaderRowIndex?: number | null
}

/** Every host's registration a project header stands for; a group move takes them together. */
export function getProjectHeaderTwins(repos: readonly Repo[], repo: Repo): Repo[] {
  const groupId = repo.projectGroupId ?? null
  return repos.filter(
    (candidate) => candidate.id === repo.id && (candidate.projectGroupId ?? null) === groupId
  )
}

export const NO_PROJECT_HEADER_DROP: ProjectHeaderDropResult = { drop: null, dropIndicatorY: null }

export function getRepoDragStateForDrop(
  repoId: string,
  result: ProjectHeaderDropResult
): RepoDragState {
  return {
    draggingRepoId: repoId,
    dropIndex: result.drop?.kind === 'reorder' ? result.drop.dropIndex : null,
    dropIndicatorY: result.dropIndicatorY,
    dropTargetHeaderRowIndex: result.dropTargetHeaderRowIndex ?? null,
    dropRegionTop: result.dropRegion?.top ?? null,
    dropRegionBottom: result.dropRegion?.bottom ?? null
  }
}

export function isSameRepoDragState(left: RepoDragState, right: RepoDragState): boolean {
  return (
    left.draggingRepoId === right.draggingRepoId &&
    left.dropIndex === right.dropIndex &&
    left.dropIndicatorY === right.dropIndicatorY &&
    left.dropTargetHeaderRowIndex === right.dropTargetHeaderRowIndex &&
    left.dropRegionTop === right.dropRegionTop &&
    left.dropRegionBottom === right.dropRegionBottom
  )
}

export function computeProjectHeaderDrop(args: {
  session: ProjectHeaderDragSession
  container: HTMLElement
  pointerY: number
  canReorder: boolean
  groupMove: ProjectHeaderGroupMove | undefined
  rootProjectHeaderKeys: readonly string[] | undefined
}): ProjectHeaderDropResult {
  const { session, container, groupMove } = args
  const containerTop = container.getBoundingClientRect().top
  const scrollTop = container.scrollTop
  const preview = (
    rects: Parameters<typeof computeProjectHeaderDropPreview>[0]['rects'],
    ids: readonly string[]
  ) =>
    computeProjectHeaderDropPreview({
      pointerY: args.pointerY,
      containerTop,
      scrollTop,
      rects,
      sidebarRepoHeaderIds: ids,
      contentBottom: container.scrollHeight
    })
  const computeReorder = (): ProjectHeaderDropResult => {
    const placed = args.canReorder
      ? preview(session.headerRects, session.sidebarRepoHeaderIds)
      : null
    return placed
      ? {
          drop: { kind: 'reorder', dropIndex: placed.dropIndex },
          dropIndicatorY: placed.dropIndicatorY
        }
      : NO_PROJECT_HEADER_DROP
  }
  if (!groupMove) {
    return computeReorder()
  }
  const localY = args.pointerY - containerTop + scrollTop
  if (localY > container.scrollHeight) {
    return NO_PROJECT_HEADER_DROP
  }
  const rootKeysForHost =
    session.sourceGroupId === null
      ? session.rootProjectHeaderKeys
      : getRootProjectHeaderKeysForHost(args.rootProjectHeaderKeys, session.sourceHostId)
  const reorderSiblingGroupIds = new Set(
    rootKeysForHost?.flatMap((key) =>
      key.startsWith('group:') ? [key.slice('group:'.length)] : []
    )
  )
  const hit = findSidebarRowAtContentY(container, localY)
  const target = resolveProjectGroupDrop({
    localY,
    hit,
    rows: groupMove.rows,
    ancestorsByRowIndex: groupMove.ancestorsByRowIndex,
    hostIdByRowIndex: groupMove.hostIdByRowIndex,
    sourceGroupId: session.sourceGroupId,
    sourceHostId: session.sourceHostId,
    reorderSiblingGroupIds,
    canDropInto: (groupId) => groupMove.canDropInto(session.repo, groupId)
  })
  if (target.kind === 'reorder') {
    return computeReorder()
  }
  if (target.kind === 'none') {
    return NO_PROJECT_HEADER_DROP
  }
  if (target.kind === 'into-group') {
    const bucketKey = `group:${target.groupId}`
    const ids = groupMove.sidebarRepoHeaderIdsByBucket.get(bucketKey) ?? []
    // Why: dropping on the header (or in "recent" order) appends; a slot only exists between projects.
    const placed =
      args.canReorder && !target.onHeader
        ? preview(measureProjectHeaderDragRects(container, bucketKey), ids)
        : null
    const headerRowIndex = hit
      ? getProjectGroupHeaderRowIndex(groupMove.ancestorsByRowIndex, hit.index, target.groupId)
      : null
    return {
      drop: { kind: 'into-group', groupId: target.groupId, dropIndex: placed?.dropIndex ?? null },
      dropIndicatorY: placed?.dropIndicatorY ?? null,
      dropRegion:
        headerRowIndex === null
          ? null
          : measureProjectGroupDropRegion(
              container,
              groupMove.ancestorsByRowIndex,
              headerRowIndex,
              target.groupId
            ),
      dropTargetHeaderRowIndex: headerRowIndex
    }
  }
  const rootKeys = args.canReorder
    ? getRootProjectHeaderKeysForHost(args.rootProjectHeaderKeys, session.sourceHostId)
    : undefined
  const placed = rootKeys
    ? preview(
        measureRootProjectHeaderDragRects(container, rootKeys, session.sourceHostId).map(
          (rect) => ({ ...rect, repoId: rect.key })
        ),
        rootKeys
      )
    : null
  if (placed) {
    return {
      drop: { kind: 'to-root', dropIndex: placed.dropIndex, rootKeys },
      dropIndicatorY: placed.dropIndicatorY
    }
  }
  // Why: with no slot to pick the project still leaves its group, so show where it will land.
  const landing = measureTopLevelDropFeedback(
    container,
    groupMove.rows,
    groupMove.ancestorsByRowIndex,
    groupMove.hostIdByRowIndex,
    session.sourceHostId
  )
  return {
    drop: { kind: 'to-root', dropIndex: null },
    dropIndicatorY: landing.indicatorY,
    dropRegion: landing.region
  }
}

export function commitProjectHeaderGroupMove(args: {
  session: ProjectHeaderDragSession
  drop: Exclude<ProjectHeaderDrop, { kind: 'reorder' }>
  groupMove: ProjectHeaderGroupMove
  orderedRepoIds: readonly string[]
  repoById: ReadonlyMap<string, Repo>
  liveRepos: readonly Repo[]
}): void {
  const { session, drop } = args
  const draggedRepo = args.liveRepos.find((repo) => isSameRepoRow(repo, session.repo))
  // Why: a group change mid-drag (another window or client) already moved the project.
  if (
    !draggedRepo ||
    (draggedRepo.projectGroupId ?? null) !== (session.repo.projectGroupId ?? null)
  ) {
    return
  }
  // Why: like a reorder, a merged multi-host header moves every twin so it cannot split.
  const twins = getProjectHeaderTwins(args.liveRepos, draggedRepo)
  if (drop.kind === 'to-root') {
    args.groupMove.onCommitMove(twins, {
      groupId: null,
      rootOrder:
        drop.rootKeys && drop.dropIndex !== null
          ? getRootOrderDropForUngroupedEntry({
              rootKeys: drop.rootKeys,
              draggedKey: `repo:${draggedRepo.id}`,
              sidebarDropIndex: drop.dropIndex
            })
          : null
    })
    return
  }
  // Why: check every twin before any write; a host saves an unknown group id as "no group".
  if (!args.groupMove.canDropInto(draggedRepo, drop.groupId)) {
    return
  }
  const siblings = (args.groupMove.sidebarRepoHeaderIdsByBucket.get(`group:${drop.groupId}`) ?? [])
    .map((repoId) => args.repoById.get(repoId))
    .filter((repo): repo is Repo => repo !== undefined)
  const repoOrderRankById = getLogicalRepoOrderRankById(args.orderedRepoIds)
  // Why: append after every member's effective rank, filtered-out ones included; the backend default ignores fallback ranks.
  const appendRanks = [
    ...siblings.map((repo, index) =>
      getEffectiveProjectGroupManualRank(repo, repoOrderRankById, index)
    ),
    ...args.liveRepos
      .filter((repo) => repo.projectGroupId === drop.groupId)
      .map((repo) => getEffectiveProjectGroupManualRank(repo, repoOrderRankById))
  ].filter(Number.isFinite)
  const order =
    drop.dropIndex !== null && siblings.length > 0
      ? getProjectGroupOrderForSidebarDrop({
          siblings,
          dropIndex: drop.dropIndex,
          repoOrderRankById
        })
      : appendRanks.length > 0
        ? Math.max(...appendRanks) + 1
        : undefined
  args.groupMove.onCommitMove(twins, { groupId: drop.groupId, order })
}
