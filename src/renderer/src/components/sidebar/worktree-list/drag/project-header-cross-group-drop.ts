import { computeProjectHeaderDropPreview, type ProjectHeaderDragRect } from './project-header-drop'
import type { ProjectGroupHeaderDragRect } from './project-group-header-drop'

export type ProjectHeaderCrossGroupDrop = {
  rootAnchor?: { repoId: string; after: boolean }
  targetBucketKey: string
  dropIndex: number
  dropIndicatorY: number
}

export function computeCrossGroupProjectDropPreview(args: {
  pointerY: number
  containerTop: number
  scrollTop: number
  contentBottom: number
  projectRects: readonly ProjectHeaderDragRect[]
  groupRects: readonly ProjectGroupHeaderDragRect[]
  sidebarRepoHeaderIdsByBucket: ReadonlyMap<string, readonly string[]>
}): ProjectHeaderCrossGroupDrop | null {
  const { projectRects, groupRects, sidebarRepoHeaderIdsByBucket } = args
  const y = args.pointerY - args.containerTop + args.scrollTop
  if (y < 0 || y > args.contentBottom) {
    return null
  }

  // Leave the edges of a root group available for interleaving projects and groups.
  const header = groupRects.findLast((rect) => y >= rect.top + 4 && y <= rect.bottom - 4)
  if (header) {
    return {
      targetBucketKey: `group:${header.groupId}`,
      dropIndex: 0,
      dropIndicatorY: header.bottom + 4
    }
  }
  const project = projectRects.findLast(
    (rect) => y >= rect.top && y <= (rect.sectionBottom ?? rect.bottom)
  )
  if (!project) {
    return null
  }
  const targetBucketKey = project.bucketKey
  if (targetBucketKey === 'ungrouped') {
    const after = y >= (project.top + project.bottom) / 2
    const edge = after
      ? Math.max(project.bottom, project.sectionBottom ?? project.bottom) + 4
      : project.top - 4
    return {
      targetBucketKey,
      rootAnchor: { repoId: project.repoId, after },
      dropIndex: project.headerIndex + Number(after),
      dropIndicatorY: Math.max(args.scrollTop, edge)
    }
  }
  const drop = computeProjectHeaderDropPreview({
    pointerY: args.pointerY,
    containerTop: args.containerTop,
    scrollTop: args.scrollTop,
    rects: projectRects.filter((rect) => rect.bucketKey === targetBucketKey),
    sidebarRepoHeaderIds: sidebarRepoHeaderIdsByBucket.get(targetBucketKey) ?? []
  })
  return drop && { targetBucketKey, ...drop }
}
