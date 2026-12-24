import { measureSidebarHeaderDragRect } from './sidebar-header-drag-geometry'
import {
  computeWorktreeSidebarHeaderDropPreview,
  type WorktreeSidebarHeaderDropPreview
} from './worktree-sidebar-header-drop-preview'
import { placeRanks } from '../../../../../../shared/sidebar-list/place-ranks'
import { compareProjectGroups } from '../../../../../../shared/sidebar-list/sections/project-group-tree'
import type { Row } from '../../../../../../shared/sidebar-list/row-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'

export type ProjectGroupHeaderDragBucketKey = string

export type ProjectGroupHeaderDragRect = {
  groupId: string
  bucketKey: ProjectGroupHeaderDragBucketKey
  // Index among sibling Project Group headers in the row model, not mounted DOM.
  headerIndex: number
  top: number
  bottom: number
  sectionBottom?: number
}

export type ProjectGroupHeaderDropPreview = WorktreeSidebarHeaderDropPreview

/** What the drag reads of a header: its bucket. The Bots section's rows reuse it. */
export type ProjectGroupHeaderDragItem = Pick<ProjectGroup, 'parentGroupId'>

export type ProjectGroupTabOrderUpdate = {
  groupId: string
  tabOrder: number
}

export const ROOT_PROJECT_GROUP_HEADER_BUCKET = 'root'

type SidebarProjectGroupHeader = ProjectGroup | { id: null } | undefined

function isConcreteProjectGroup(
  projectGroup: SidebarProjectGroupHeader
): projectGroup is ProjectGroup {
  return typeof projectGroup?.id === 'string'
}

/** By id; the order settles equal ranks as the sidebar does. */
export function getProjectGroupsInSidebarOrder(
  groups: readonly ProjectGroup[]
): Map<string, ProjectGroup> {
  return new Map(groups.toSorted(compareProjectGroups).map((group) => [group.id, group]))
}

export function getProjectGroupHeaderDragBucketKey(
  group: Pick<ProjectGroup, 'parentGroupId'>,
  projectGroupById?: ReadonlyMap<string, ProjectGroupHeaderDragItem>
): ProjectGroupHeaderDragBucketKey {
  const parentGroupId = group.parentGroupId ?? null
  if (!parentGroupId) {
    return ROOT_PROJECT_GROUP_HEADER_BUCKET
  }
  if (projectGroupById && !projectGroupById.has(parentGroupId)) {
    return ROOT_PROJECT_GROUP_HEADER_BUCKET
  }
  return `parent:${parentGroupId}`
}

export function getSidebarOrderedProjectGroupHeaderIdsByBucket(
  rows: readonly Row[],
  projectGroupById?: ReadonlyMap<string, ProjectGroup>
): Map<ProjectGroupHeaderDragBucketKey, string[]> {
  const buckets = new Map<ProjectGroupHeaderDragBucketKey, string[]>()
  for (const row of rows) {
    if (
      row.type !== 'header' ||
      row.repo ||
      row.repeated ||
      !isConcreteProjectGroup(row.projectGroup)
    ) {
      continue
    }
    const bucketKey = getProjectGroupHeaderDragBucketKey(row.projectGroup, projectGroupById)
    const list = buckets.get(bucketKey) ?? []
    list.push(row.projectGroup.id)
    buckets.set(bucketKey, list)
  }
  return buckets
}

export function mapSidebarProjectGroupDropIndexToSiblingInsertIndex(args: {
  sidebarDropIndex: number
  sourceIndex: number
  siblingCount: number
}): number {
  // Convert the row-model insertion slot to the sibling list with the dragged header removed.
  const adjustedDropIndex =
    args.sourceIndex >= 0 && args.sidebarDropIndex > args.sourceIndex
      ? args.sidebarDropIndex - 1
      : args.sidebarDropIndex
  return Math.max(0, Math.min(args.siblingCount, adjustedDropIndex))
}

/** The listed siblings as the drop orders them; none when it moves nothing. */
export function getHeaderOrderForSidebarDrop(args: {
  sidebarProjectGroupHeaderIds: readonly string[]
  draggedGroupId: string
  sidebarDropIndex: number
}): string[] {
  const sourceIndex = args.sidebarProjectGroupHeaderIds.indexOf(args.draggedGroupId)
  if (sourceIndex === -1) {
    return []
  }
  const siblingIds = args.sidebarProjectGroupHeaderIds.filter(
    (groupId) => groupId !== args.draggedGroupId
  )
  const siblingDropIndex = mapSidebarProjectGroupDropIndexToSiblingInsertIndex({
    sidebarDropIndex: args.sidebarDropIndex,
    sourceIndex,
    siblingCount: siblingIds.length
  })
  const sourceIndexInSiblings = Math.min(sourceIndex, siblingIds.length)
  if (siblingDropIndex === sourceIndexInSiblings) {
    return []
  }
  return siblingIds.toSpliced(siblingDropIndex, 0, args.draggedGroupId)
}

export function getProjectGroupTabOrderUpdates(
  orderedIds: readonly string[],
  draggedGroupId: string,
  projectGroupById: ReadonlyMap<string, Pick<ProjectGroup, 'parentGroupId' | 'tabOrder'>>
): ProjectGroupTabOrderUpdate[] {
  const bucketOf = (id: string): string | undefined => {
    const group = projectGroupById.get(id)
    return group && getProjectGroupHeaderDragBucketKey(group, projectGroupById)
  }
  const siblings = [...projectGroupById]
    .filter(([id]) => bucketOf(id) === bucketOf(draggedGroupId))
    .map(([id, { tabOrder }]) => ({ id, rank: tabOrder }))
    .sort((left, right) => left.rank - right.rank)
  return placeRanks(siblings, orderedIds).map(({ id, rank }) => ({ groupId: id, tabOrder: rank }))
}

export function measureProjectGroupHeaderDragRects(
  container: HTMLElement,
  bucketKey?: ProjectGroupHeaderDragBucketKey
): ProjectGroupHeaderDragRect[] {
  const containerRect = container.getBoundingClientRect()
  const rects: ProjectGroupHeaderDragRect[] = []
  container.querySelectorAll<HTMLElement>('[data-project-group-header-id]').forEach((element) => {
    const groupId = element.getAttribute('data-project-group-header-id')
    const elementBucketKey = element.getAttribute('data-project-group-header-bucket')
    const rawHeaderIndex = element.getAttribute('data-project-group-header-index')
    const headerIndex = rawHeaderIndex === null ? Number.NaN : Number(rawHeaderIndex)
    if (!groupId || !elementBucketKey || !Number.isFinite(headerIndex)) {
      return
    }
    if (bucketKey !== undefined && elementBucketKey !== bucketKey) {
      return
    }
    rects.push({
      groupId,
      bucketKey: elementBucketKey,
      headerIndex,
      ...measureSidebarHeaderDragRect(
        element,
        container,
        containerRect,
        'data-project-group-header-section-end'
      )
    })
  })
  rects.sort((left, right) => left.top - right.top)
  return rects
}

export function computeProjectGroupHeaderDropPreview(args: {
  pointerY: number
  containerTop: number
  scrollTop: number
  rects: readonly ProjectGroupHeaderDragRect[]
  sidebarProjectGroupHeaderIds: readonly string[]
  contentBottom?: number
}): ProjectGroupHeaderDropPreview | null {
  const { rects, sidebarProjectGroupHeaderIds } = args
  return computeWorktreeSidebarHeaderDropPreview({
    pointerY: args.pointerY,
    containerTop: args.containerTop,
    scrollTop: args.scrollTop,
    rects,
    headerCount: sidebarProjectGroupHeaderIds.length,
    getId: (rect) => rect.groupId,
    contentBottom: args.contentBottom
  })
}
