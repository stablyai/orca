// One client's view of main's layout frames: each workspace's layout projected for that client.

import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyPublishedLayoutRecordChanges,
  splitPublishedLayout,
  joinPublishedLayout,
  type PublishedLayoutRecords,
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

export type LayoutFrameProjection = (
  frame: WorkspaceLayoutStreamFrame
) => WorkspaceLayoutStreamFrame

/** `touches` says whether a layout holds anything `project` changes; others pass as they are.
 *  Re-diff whole projected layouts: a delta alone may omit the group a hidden record made empty. */
export function createLayoutFrameProjection(
  project: (layout: PublishedWorkspaceLayout) => PublishedWorkspaceLayout,
  touches: (records: PublishedLayoutRecords) => boolean
): LayoutFrameProjection {
  const presence = new WeakMap<PublishedLayoutRecords, boolean>()
  const touched = (records: PublishedLayoutRecords | undefined): boolean => {
    if (!records) {
      return false
    }
    const cached = presence.get(records)
    if (cached !== undefined) {
      return cached
    }
    const found = touches(records)
    presence.set(records, found)
    return found
  }
  const layouts = new Map<string, PublishedLayoutRecords>()
  return (frame) => {
    switch (frame.type) {
      case 'end':
        layouts.clear()
        return frame
      case 'removed':
        layouts.delete(frame.key)
        return frame
      case 'snapshot':
        layouts.clear()
        return {
          ...frame,
          workspaces: frame.workspaces.map(({ key, layout }) => {
            layouts.set(key, splitPublishedLayout(layout))
            return { key, layout: project(layout) }
          })
        }
      case 'workspace':
        layouts.set(frame.key, splitPublishedLayout(frame.layout))
        return { ...frame, layout: project(frame.layout) }
      case 'records':
        return {
          ...frame,
          workspaces: frame.workspaces.flatMap((change) => {
            const before = layouts.get(change.key)
            if (change.change === 'removed') {
              layouts.delete(change.key)
              return [change]
            }
            const after =
              change.change === 'layout'
                ? splitPublishedLayout(change.layout)
                : applyPublishedLayoutRecordChanges(before!, change)
            layouts.set(change.key, after)
            if (!touched(before) && !touched(after)) {
              return [change]
            }
            const projected = project(joinPublishedLayout(after))
            const diff = diffPublishedLayouts(
              change.key,
              before ? indexPublishedLayout(project(joinPublishedLayout(before))) : null,
              indexPublishedLayout(projected),
              projected
            )
            return diff ? [diff] : []
          })
        }
    }
  }
}
