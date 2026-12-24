import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { isMarkdownPreviewTab } from '../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { parseOwnedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import { filterWorkspaceSessionTabs } from '../../../shared/workspace-session/workspace-session-tab-filter'
import { repairRestoredSessions } from './tab-terminal-pane-binding-repair'

/** Drops editor tabs whose file no workspace saved: nothing can draw them, yet every save kept them
 *  (#27983). Only at load, when no open tab's view or record is still on its way. */
export function dropOrphanEditorTabsAtLoad(state: PersistedState): PersistedState {
  // Every workspace of every host: a tab may sit beside another workspace's file.
  const savedPaths = new Set(
    [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})].flatMap(
      (session) =>
        Object.values(session?.openFilesByWorktree ?? {}).flatMap((files) =>
          files.map((file) => file.filePath)
        )
    )
  )
  return repairRestoredSessions(state, (session) =>
    filterWorkspaceSessionTabs(session, (_owner, tab) => {
      // A markdown preview is saved as its tab alone.
      if (tab.contentType !== 'editor' || isMarkdownPreviewTab(tab)) {
        return true
      }
      return savedPaths.has(parseOwnedEditorFileId(tab.entityId)?.filePath ?? tab.entityId)
    })
  )
}
