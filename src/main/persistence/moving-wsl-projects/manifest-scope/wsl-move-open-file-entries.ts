import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'

/** A file opened as `C:\…\a.ts` and `C:/…/a.ts` is one path on the host, so it gets one entry there. */
export function withOneEntryPerOpenFile(session: WorkspaceSessionState): WorkspaceSessionState {
  if (!session.openFilesByWorktree) {
    return session
  }
  return {
    ...session,
    openFilesByWorktree: Object.fromEntries(
      Object.entries(session.openFilesByWorktree).map(([owner, files]) => {
        const kept = new Map<string, PersistedOpenFile>()
        for (const file of files) {
          const key = editorFileKey(file)
          const first = kept.get(key)
          // A preview tab is replaced by the next file opened; a tab the user kept must not be.
          if (!first || (first.isPreview && !file.isPreview)) {
            kept.set(key, file)
          }
        }
        return [owner, [...kept.values()]]
      })
    )
  }
}
