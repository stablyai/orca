// Shown workspaces main removed: they build from no layout, so what the store shows of them goes.

import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

/** Workspaces the frame took out of the cache. */
function workspacesLeft(
  before: WorkspaceLayoutCache,
  after: WorkspaceLayoutCache,
  frame: WorkspaceLayoutChangeFrame
): string[] {
  const keys =
    frame.type === 'snapshot'
      ? Object.keys(before)
      : frame.type === 'removed'
        ? [frame.key]
        : frame.type === 'records'
          ? frame.workspaces.map((change) => change.key)
          : []
  return keys.filter((key) => key in before && !(key in after))
}

export function createRemovedWorkspaces() {
  const removed = new Set<string>()
  return {
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      before: WorkspaceLayoutCache,
      after: WorkspaceLayoutCache,
      frame: WorkspaceLayoutChangeFrame,
      shown: ReadonlySet<string>
    ): void {
      for (const key of workspacesLeft(before, after, frame)) {
        if (shown.has(key)) {
          removed.add(key)
        }
      }
    },
    /** The removed ones still absent that the source owns, as builds of this flush. */
    takeInto(
      cache: WorkspaceLayoutCache,
      owns: (key: string) => boolean,
      workspaceBuilt: string[]
    ): void {
      workspaceBuilt.push(...[...removed].filter((key) => !cache[key] && owns(key)))
      removed.clear()
    },
    clear: (): void => removed.clear()
  }
}
