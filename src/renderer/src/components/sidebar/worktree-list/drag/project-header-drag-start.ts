import { getRootProjectHeaderDragKeys } from './root-project-header-drop'
import type { PointerEvent } from 'react'

import {
  getProjectHeaderDragBucketKey,
  type ProjectHeaderDragBucketKey
} from './project-header-drop'
import {
  isProjectHeaderDragHandleTarget,
  isRepoHeaderActionTarget,
  type ProjectHeaderDragSession
} from './project-header-drag-contract'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function createProjectHeaderDragSession(args: {
  event: PointerEvent<HTMLElement>
  repo: Repo
  sidebarRepoHeaderIdsByBucket: ReadonlyMap<ProjectHeaderDragBucketKey, readonly string[]>
  usesProjectGrouping: boolean
  rootProjectHeaderKeys?: readonly string[]
  getScrollContainer: () => HTMLElement | null
}): ProjectHeaderDragSession | null {
  if (args.event.button !== 0) {
    return null
  }
  if (!isProjectHeaderDragHandleTarget(args.event.target, args.event.currentTarget)) {
    return null
  }
  if (isRepoHeaderActionTarget(args.event.target, args.event.currentTarget)) {
    return null
  }
  const bucketKey = getProjectHeaderDragBucketKey(args.repo)
  const rootProjectHeaderHostId = args.rootProjectHeaderKeys?.some((key) => key.startsWith('host:'))
    ? args.event.currentTarget.dataset.rootProjectHeaderHost
    : undefined
  const rootProjectHeaderKeys =
    bucketKey !== 'ungrouped'
      ? undefined
      : getRootProjectHeaderDragKeys(
          args.rootProjectHeaderKeys,
          `repo:${args.repo.id}`,
          rootProjectHeaderHostId
        )
  const sidebarRepoHeaderIds =
    rootProjectHeaderKeys ?? args.sidebarRepoHeaderIdsByBucket.get(bucketKey) ?? []
  // A lone project cannot move within its bucket; preserve the collapse click unless grouping enables cross-group moves.
  if (
    sidebarRepoHeaderIds.length <= 1 &&
    !args.usesProjectGrouping &&
    !window.api?.ownership?.dropTarget
  ) {
    return null
  }
  const container = args.getScrollContainer()
  if (!container) {
    return null
  }
  const handleEl = args.event.currentTarget
  // Delay pointer capture until promotion so ordinary clicks can still toggle collapse.
  return {
    repo: args.repo,
    bucketKey,
    sidebarRepoHeaderIds,
    sidebarRepoHeaderIdsByBucket: args.sidebarRepoHeaderIdsByBucket,
    usesProjectGrouping: args.usesProjectGrouping,
    pointerId: args.event.pointerId,
    pointerType: args.event.pointerType,
    aliasedPointerId: null,
    ignoredPenPointerIds: new Set(),
    rootProjectHeaderKeys,
    rootProjectHeaderHostId,
    headerRects: [],
    allProjectHeaderRects: [],
    groupHeaderRects: [],
    handleEl,
    startX: args.event.clientX,
    startY: args.event.clientY,
    latestPointerY: args.event.clientY,
    promoted: false
  }
}
