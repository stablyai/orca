import {
  getRootProjectHeaderDragKeys,
  measureRootProjectHeaderDragRects
} from './root-project-header-drop'
import type { PointerEvent } from 'react'

import {
  getProjectGroupHeaderDragBucketKey,
  measureProjectGroupHeaderDragRects,
  type ProjectGroupHeaderDragBucketKey,
  type ProjectGroupHeaderDragItem
} from './project-group-header-drop'
import {
  isProjectGroupHeaderActionTarget,
  isProjectGroupHeaderDragHandleTarget,
  type ProjectGroupHeaderDragSession
} from './project-group-header-drag-contract'

export function measureDragHeaderRects(
  container: HTMLElement,
  drag: Pick<
    ProjectGroupHeaderDragSession,
    'bucketKey' | 'rootProjectHeaderKeys' | 'rootProjectHeaderHostId'
  >
): ProjectGroupHeaderDragSession['headerRects'] {
  return drag.rootProjectHeaderKeys
    ? measureRootProjectHeaderDragRects(
        container,
        drag.rootProjectHeaderKeys,
        drag.rootProjectHeaderHostId
      ).map((rect) => ({ ...rect, groupId: rect.key }))
    : measureProjectGroupHeaderDragRects(container, drag.bucketKey)
}

export function createProjectGroupHeaderDragSession(args: {
  event: PointerEvent<HTMLElement>
  allowWindowDrop?: boolean
  groupId: string
  projectGroupById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
  sidebarProjectGroupHeaderIdsByBucket: ReadonlyMap<
    ProjectGroupHeaderDragBucketKey,
    readonly string[]
  >
  rootProjectHeaderKeys?: readonly string[]
  getScrollContainer: () => HTMLElement | null
}): ProjectGroupHeaderDragSession | null {
  if (args.event.button !== 0) {
    return null
  }
  if (!isProjectGroupHeaderDragHandleTarget(args.event.target, args.event.currentTarget)) {
    return null
  }
  if (isProjectGroupHeaderActionTarget(args.event.target, args.event.currentTarget)) {
    return null
  }
  const group = args.projectGroupById.get(args.groupId)
  if (!group) {
    return null
  }
  const bucketKey = getProjectGroupHeaderDragBucketKey(group, args.projectGroupById)
  const rootProjectHeaderHostId = args.rootProjectHeaderKeys?.some((key) => key.startsWith('host:'))
    ? args.event.currentTarget.dataset.rootProjectHeaderHost
    : undefined
  const rootProjectHeaderKeys = getRootProjectHeaderDragKeys(
    args.rootProjectHeaderKeys,
    `group:${args.groupId}`,
    rootProjectHeaderHostId
  )
  const sidebarProjectGroupHeaderIds =
    rootProjectHeaderKeys ?? args.sidebarProjectGroupHeaderIdsByBucket.get(bucketKey) ?? []
  // Why: a lone group in a parent bucket cannot move without reparenting.
  if (sidebarProjectGroupHeaderIds.length <= 1 && !args.allowWindowDrop) {
    return null
  }
  const container = args.getScrollContainer()
  if (!container) {
    return null
  }
  const handleEl = args.event.currentTarget
  // Delay pointer capture until promotion so ordinary clicks can still toggle collapse.
  return {
    groupId: args.groupId,
    bucketKey,
    sidebarProjectGroupHeaderIds,
    pointerId: args.event.pointerId,
    pointerType: args.event.pointerType,
    aliasedPointerId: null,
    ignoredPenPointerIds: new Set(),
    rootProjectHeaderKeys,
    rootProjectHeaderHostId,
    headerRects: measureDragHeaderRects(container, {
      bucketKey,
      rootProjectHeaderKeys,
      rootProjectHeaderHostId
    }),
    handleEl,
    startX: args.event.clientX,
    startY: args.event.clientY,
    latestPoint: { clientX: args.event.clientX, clientY: args.event.clientY },
    promoted: false
  }
}
