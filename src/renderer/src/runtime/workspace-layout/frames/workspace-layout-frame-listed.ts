// Workspaces a sync shows as terminal rows only (a server's unopened ones), and the shown or listed
// workspaces main removed: those build from no layout, so what the store shows of them goes.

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

export function createListedWorkspaces() {
  const listed = new Set<string>()
  const removedShown = new Set<string>()
  const removedListed = new Set<string>()
  return {
    keys: listed as ReadonlySet<string>,
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      before: WorkspaceLayoutCache,
      after: WorkspaceLayoutCache,
      frame: WorkspaceLayoutChangeFrame,
      shown: ReadonlySet<string>
    ): void {
      for (const key of workspacesLeft(before, after, frame)) {
        if (shown.has(key)) {
          removedShown.add(key)
        } else if (listed.has(key)) {
          removedListed.add(key)
        }
      }
    },
    /** A workspace the window does not draw: whether its rows build this flush. */
    undrawn(key: string, lists: boolean, changed: boolean): boolean {
      if (!lists) {
        listed.delete(key)
        return false
      }
      if (changed || !listed.has(key)) {
        listed.add(key)
        return true
      }
      return false
    },
    forget: (key: string): void => {
      listed.delete(key)
    },
    /** The removed ones still absent, as this flush's builds. */
    takeRemoved(
      cache: WorkspaceLayoutCache,
      workspaceBuilt: string[],
      listedBuilt: string[]
    ): void {
      workspaceBuilt.push(...[...removedShown].filter((key) => !cache[key]))
      listedBuilt.push(...[...removedListed].filter((key) => !cache[key]))
      removedShown.clear()
      removedListed.clear()
    },
    clear: (): void => listed.clear()
  }
}
