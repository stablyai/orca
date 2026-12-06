import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { withoutRecoveredStrandedDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { buildValidWorktreeIdsForSessionHydration } from '../../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { migrateHydratedEditorTabsAndGroups } from '../file-ids/hydrated-editor-file-ids'
import { placedFilesRekeyPatch } from '../file-ids/placed-file-ids'
import { buildHydratedEditorSessionState } from './hydrated-editor-session-state'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'

export function createHydrateEditorSession(
  set: EditorSet,
  _get: EditorGet
): Pick<
  EditorSlice,
  'hydrateEditorSession' | 'strandedEditorDrafts' | 'settleRecoveredStrandedEditorDrafts'
> {
  return {
    strandedEditorDrafts: {},
    settleRecoveredStrandedEditorDrafts: (recovered) =>
      set((s) => {
        const next = withoutRecoveredStrandedDrafts(s.strandedEditorDrafts, recovered)
        return next === s.strandedEditorDrafts ? s : { strandedEditorDrafts: next }
      }),
    hydrateEditorSession: (session, options) => {
      set((current) => {
        const rekeyed = options?.replaceWorkspaceKeys
          ? placedFilesRekeyPatch(current, current.unifiedTabsByWorktree)
          : {}
        const s = { ...current, ...rekeyed }
        const validWorktreeIds = buildValidWorktreeIdsForSessionHydration(
          s,
          Object.keys(session.openFilesByWorktree ?? {})
        )
        validWorktreeIds.add(FLOATING_TERMINAL_WORKTREE_ID)
        for (const workspace of selectFolderWorkspaces(s)) {
          validWorktreeIds.add(folderWorkspaceKey(workspace.id))
        }
        addAdditionalValidWorkspaceKeys(validWorktreeIds, options)
        const replaceKeys = options?.replaceWorkspaceKeys
          ? new Set(options.replaceWorkspaceKeys)
          : null
        if (replaceKeys) {
          for (const key of replaceKeys) {
            validWorktreeIds.add(key)
          }
        }

        const { state, editorFileIdMigrationsByWorktree } = buildHydratedEditorSessionState(
          session,
          validWorktreeIds,
          // Why: use the store's activeWorktreeId — hydrateWorkspaceSession may have nulled an invalid ID, and we must respect that.
          s.activeWorktreeId,
          new Set(options?.wslMovedChatWorkspaceKeys),
          replaceKeys
            ? {
                current: s,
                replaceWorkspaceKeys: replaceKeys,
                preserveActiveSelection: options?.preserveActiveSelection
              }
            : undefined,
          replaceKeys ? s.unifiedTabsByWorktree : undefined
        )
        return {
          ...rekeyed,
          ...state,
          ...migrateHydratedEditorTabsAndGroups(s, editorFileIdMigrationsByWorktree)
        }
      })
    }
  }
}
