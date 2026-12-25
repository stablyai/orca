// A workspace the server's list left out is back: texts main kept for it whose tab did not come along
// go through the stranded-draft recovery, as at a start.

import { withdrawClosedUnsavedFiles } from '@/components/editor/model-lifetime/retention/closed-unsaved-files-toast'
import { withSavedStrandedDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { useAppStore } from '@/store/index'
import { drawsServerWorkspaceFrames } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { unsavedDraftFiles } from '../../../../../shared/workspace-session/repeated-editor-files'

export function createReturnedWorkspaceTexts(environmentId: string): {
  noteGone: (workspaceKeys: readonly string[]) => void
  recover: (drawnKeys: readonly string[]) => Promise<void>
} {
  const gone = new Set<string>()
  return {
    noteGone: (workspaceKeys) => workspaceKeys.forEach((key) => gone.add(key)),
    recover: async (drawnKeys) => {
      const { groupsByWorktree } = useAppStore.getState()
      const returned = drawnKeys.filter(
        (key) => gone.has(key) && drawsServerWorkspaceFrames(groupsByWorktree, environmentId, key)
      )
      if (returned.length === 0) {
        return
      }
      returned.forEach((key) => gone.delete(key))
      try {
        const session = await window.api.session.get(toRuntimeExecutionHostId(environmentId), {
          workspaceKeys: returned
        })
        // Drawn with no tab at all still says that the files have none.
        const unifiedTabs = Object.fromEntries(
          returned.map((key) => [key, session.unifiedTabs?.[key] ?? []])
        )
        const { openFilesByWorktree } = session
        const kept = returned.flatMap((key) => unsavedDraftFiles(openFilesByWorktree?.[key] ?? []))
        withdrawClosedUnsavedFiles(environmentId, kept)
        useAppStore.setState((state) => ({
          strandedEditorDrafts: withSavedStrandedDrafts(state.strandedEditorDrafts, returned, {
            openFilesByWorktree,
            unifiedTabs
          })
        }))
      } catch (error) {
        returned.forEach((key) => gone.add(key))
        console.warn('[layout-owner] reading the texts of a returned workspace failed', error)
      }
    }
  }
}
