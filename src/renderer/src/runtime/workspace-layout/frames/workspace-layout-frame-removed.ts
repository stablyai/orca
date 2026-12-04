// Shown workspaces main removed: they build from no layout, so what the store shows of them goes.

import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

export function createRemovedWorkspaces() {
  const removed = new Set<string>()
  return {
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
      after: WorkspaceLayoutCache,
      shown: ReadonlySet<string>
    ): void {
      for (const [key, prev] of previous) {
        if (prev !== undefined && !Object.hasOwn(after, key) && shown.has(key)) {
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
      if (removed.size === 0) {
        return
      }
      for (const key of removed) {
        if (!cache[key] && owns(key)) {
          workspaceBuilt.push(key)
        }
      }
      removed.clear()
    },
    clear: (): void => removed.clear()
  }
}
