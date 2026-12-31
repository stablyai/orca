import type React from 'react'
import { getHeaderDragRepo, type GroupHeaderRow } from '#shared/sidebar-list/row-types'
import {
  getRootProjectHeaderKey,
  getRootProjectHeaderOccurrenceKey
} from '../drag/root-project-header-drop'
import type { WorktreeSidebarHeaderDrag } from '../drag/use-header-drag'

export type SectionHeaderDragModel = {
  isDraggable: boolean
  isDragging: boolean
  /** The drag code finds and measures headers by these. */
  headerAttributes: Record<`data-${string}`, string | number | undefined>
  /** Marks where a press starts a drag. */
  handleAttributes: Record<`data-${string}`, string | undefined>
  onPointerDown: ((event: React.PointerEvent<HTMLElement>) => void) | undefined
}

/** How a project or project group header takes part in sidebar reordering; every other header gets no drag. */
export function sectionHeaderDragModel({
  row,
  headerDrag,
  isRepoHeader,
  projectGroupId,
  windowsAcceptDrops,
  getRowStart
}: {
  row: GroupHeaderRow
  headerDrag: WorktreeSidebarHeaderDrag
  isRepoHeader: boolean
  projectGroupId: string | undefined
  /** Another window can take the header, so even a lone one drags. */
  windowsAcceptDrops: boolean
  /** Where a row starts in the list; absent when section ends are measured from the DOM instead. */
  getRowStart?: (index: number) => number
}): SectionHeaderDragModel {
  const sectionEnd = (endRow: number | undefined): number | undefined =>
    endRow === undefined ? undefined : getRowStart?.(endRow)
  const usesRootProjectDrag = Boolean(
    headerDrag.rootProjectHeaderKeys && (row.projectGroupDepth ?? 0) === 0
  )
  const rootKey = usesRootProjectDrag ? getRootProjectHeaderKey(row) : undefined
  const rootOccurrenceKey = rootKey
    ? getRootProjectHeaderOccurrenceKey(rootKey, row.hostId)
    : undefined
  const rootSiblingCount =
    rootKey && rootOccurrenceKey
      ? (headerDrag.rootProjectHeaderCountByOccurrenceKey.get(rootOccurrenceKey) ??
        headerDrag.rootProjectHeaderCountByOccurrenceKey.get(
          getRootProjectHeaderOccurrenceKey(rootKey)
        ))
      : undefined

  const repo = isRepoHeader
    ? usesRootProjectDrag
      ? (row.anchorRepo ?? row.repo)
      : getHeaderDragRepo(row)
    : undefined
  const repoBucket = repo && headerDrag.repoHeaderBucketByRepoId.get(repo.id)
  const isRepoDraggable = Boolean(
    repo?.id &&
    repoBucket &&
    (windowsAcceptDrops ||
      (headerDrag.canReorderRepoHeaders &&
        (rootSiblingCount ?? headerDrag.sidebarRepoHeaderIdsByBucket.get(repoBucket)?.length ?? 0) >
          1))
  )

  const groupId = row.repeated && !usesRootProjectDrag ? undefined : projectGroupId
  const groupBucket =
    groupId === undefined ? undefined : headerDrag.projectGroupHeaderBucketByGroupId.get(groupId)
  const isGroupDraggable = Boolean(
    groupId &&
    groupBucket &&
    (windowsAcceptDrops ||
      (headerDrag.canReorderProjectGroupHeaders &&
        (rootSiblingCount ??
          headerDrag.sidebarProjectGroupHeaderIdsByBucket.get(groupBucket)?.length ??
          0) > 1))
  )

  const handleAttributes = {
    'data-repo-header-drag-handle': isRepoDraggable ? '' : undefined,
    'data-project-group-header-drag-handle': isGroupDraggable ? '' : undefined
  }
  return {
    isDraggable: isRepoDraggable || isGroupDraggable,
    isDragging:
      headerDrag.repoDrag.state.draggingRepoId === repo?.id ||
      headerDrag.projectGroupDrag.state.draggingGroupId === groupId,
    headerAttributes: {
      'data-root-project-header-key': rootKey,
      'data-root-project-header-host': rootKey ? (row.hostId ?? '') : undefined,
      'data-root-project-header-section-end': rootOccurrenceKey
        ? sectionEnd(headerDrag.rootProjectHeaderSectionEndRowByKey.get(rootOccurrenceKey))
        : undefined,
      'data-repo-header-id': repo?.id,
      'data-repo-header-index': repo && headerDrag.repoHeaderIndexByRepoId.get(repo.id),
      'data-repo-header-bucket': repoBucket,
      'data-repo-header-section-end': repo?.id
        ? sectionEnd(headerDrag.repoHeaderSectionEndRowByRepoId.get(repo.id))
        : undefined,
      'data-project-group-header-id': groupId,
      'data-project-group-header-index':
        groupId === undefined
          ? undefined
          : headerDrag.projectGroupHeaderIndexByGroupId.get(groupId),
      'data-project-group-header-bucket': groupBucket,
      'data-project-group-header-section-end': groupId
        ? sectionEnd(headerDrag.projectGroupHeaderSectionEndRowByGroupId.get(groupId))
        : undefined,
      // Padding remains a drag handle; only the title shows grab so action buttons never inherit it.
      ...handleAttributes
    },
    handleAttributes,
    onPointerDown:
      isRepoDraggable && repo
        ? (event) => headerDrag.repoDrag.onHandlePointerDown(event, repo)
        : isGroupDraggable && groupId
          ? (event) => headerDrag.projectGroupDrag.onHandlePointerDown(event, groupId)
          : undefined
  }
}
