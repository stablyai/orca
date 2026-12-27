import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'

export function isHostBrowseFile(openFiles: readonly OpenFile[], fileId: string): boolean {
  return openFiles.some((file) => file.id === fileId && file.hostBrowse === true)
}

/** Whether a file became, or stopped being, a Host file since the saved tabs were last built. */
export function hostBrowseFilesChanged(
  previous: readonly OpenFile[] | undefined | null,
  next: readonly OpenFile[]
): boolean {
  if (!previous || previous === next) {
    return false
  }
  const wasHostBrowse = new Map(previous.map((file) => [file.id, file.hostBrowse === true]))
  return next.some((file) => (wasHostBrowse.get(file.id) ?? false) !== (file.hostBrowse === true))
}

/**
 * Why: Host-mode files are not persisted, and hydration keeps editor chrome with no
 * backing file, so their tabs must not be written either.
 */
export function withoutHostBrowseEditorTabs(
  openFiles: readonly OpenFile[] | undefined,
  tabsByWorktree: Record<string, Tab[]>
): Record<string, Tab[]> {
  const sessionOnlyEditorIds = new Set(
    (openFiles ?? []).filter((file) => file.hostBrowse === true).map((file) => file.id)
  )
  if (sessionOnlyEditorIds.size === 0) {
    return tabsByWorktree
  }
  const result = { ...tabsByWorktree }
  // Why: Host tabs only open in this window's own workspaces; a teammate's viewed tabs are theirs.
  for (const [worktreeId, tabs] of ownWorkspaceEntries(tabsByWorktree)) {
    const kept = tabs.filter(
      (tab) => !(isEditorTabContentType(tab.contentType) && sessionOnlyEditorIds.has(tab.entityId))
    )
    // Why: the session cache is keyed by array identity; keep it when nothing was dropped.
    if (kept.length !== tabs.length) {
      result[worktreeId] = kept
    }
  }
  return result
}
