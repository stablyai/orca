// Which files other windows showed in the layout this window last drew. A frame overwrites the cached layout before the flush that draws it.

import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

type DrawnList = { readonly hostId: ExecutionHostId; readonly files: readonly string[] }

/** One per frame stream; only workspaces split across windows have a list. */
export function createDrawnFilesElsewhere() {
  const drawn = new Map<string, DrawnList>()
  const forget = (keys: Iterable<string>): void => {
    for (const key of keys) {
      drawn.delete(key)
    }
  }
  return {
    /** False when nothing is known. The host guards a workspace id that two hosts share. */
    showedAlone(key: string, hostId: ExecutionHostId | null, filePath: string): boolean {
      const list = drawn.get(key)
      return list !== undefined && list.hostId === hostId && !list.files.includes(filePath)
    },
    noteDrawn(
      keys: Iterable<string>,
      cache: WorkspaceLayoutCache,
      hostIdOf: (key: string) => ExecutionHostId | null
    ): void {
      for (const key of keys) {
        const files = cache[key]?.filesInOtherWindows
        const hostId = files ? hostIdOf(key) : null
        if (files && hostId) {
          drawn.set(key, { hostId, files })
        } else {
          drawn.delete(key)
        }
      }
    },
    forget,
    /** The window may show these from elsewhere meanwhile. */
    forgetUndrawn: (draws: (key: string) => boolean): void =>
      forget([...drawn.keys()].filter((key) => !draws(key))),
    clear: (): void => drawn.clear()
  }
}

export type DrawnFilesElsewhere = ReturnType<typeof createDrawnFilesElsewhere>
