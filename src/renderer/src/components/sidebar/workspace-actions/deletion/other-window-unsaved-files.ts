import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace,
  splitWindowsElsewhere,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'

export type RemovalUnsavedFile = Pick<OpenFile, 'id' | 'worktreeId' | 'filePath' | 'relativePath'>

/** One shared list, so a removal with nothing elsewhere re-renders no dialog. */
export const NO_UNSAVED_FILES: readonly RemovalUnsavedFile[] = []

/** Another window draws a workspace this removal closes, or tabs of it; this window cannot see their text. */
function isShownInOtherWindow(targets: readonly WorktreePurgeTarget[]): boolean {
  return targets.some(
    ({ id, hostId }) =>
      splitWindowsElsewhere(id, hostId).length > 0 ||
      ownerWindowKeyOfWorkspace(id, hostId) !== currentWindowKey()
  )
}

/** Unsaved files that tabs in other windows hold in the workspaces a removal closes. */
export async function listOtherWindowUnsavedFiles(
  targets: readonly WorktreePurgeTarget[]
): Promise<readonly RemovalUnsavedFile[]> {
  if (!isShownInOtherWindow(targets)) {
    return NO_UNSAVED_FILES
  }
  const files = new Map<string, RemovalUnsavedFile>()
  const tabs = await window.api.ownership?.listOtherWindowTabs?.(
    targets.map(({ id, hostId }) => workspaceRefForRenderer(id, hostId))
  )
  for (const tab of tabs ?? []) {
    const removed = targets.some(
      ({ id, hostId }) => id === tab.workspaceKey && (!hostId || hostId === tab.hostId)
    )
    if (removed && tab.isDirty) {
      const filePath = tab.filePath ?? tab.entityId
      const id = `${tab.hostId}|${tab.workspaceKey}|${filePath}`
      files.set(id, {
        id,
        worktreeId: tab.workspaceKey,
        filePath,
        relativePath: tab.secondaryText ?? tab.title
      })
    }
  }
  return [...files.values()]
}

/** For a removal that skips its dialog: asks after all when another window holds unsaved text. */
export function runUnlessUnsavedInOtherWindow(
  targets: readonly WorktreePurgeTarget[],
  remove: () => void,
  ask: () => void
): void {
  if (!isShownInOtherWindow(targets)) {
    remove()
    return
  }
  // Asks on a failed lookup too: a needless question costs less than lost text.
  void listOtherWindowUnsavedFiles(targets).then(
    (files) => (files.length > 0 ? ask() : remove()),
    ask
  )
}
