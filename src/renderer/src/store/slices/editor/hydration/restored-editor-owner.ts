import type { EditorSlice } from '../types/editor-slice'
import type { RestoredEditorOwnerResult } from '../types/restored-editor-owner'
import { buildRestoredEditorOwnerTransition } from './restored-editor-owner-transition'
import { reparentRestoredEditorThroughLayoutOwner } from '../tabs/restored-editor-move-through-layout-owner'
import { updateEditorBuffer } from '../buffers/editor-buffer-record'
import { takeRestoredActiveEditor } from './restored-active-editor'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import type { ActiveWorktreeStateTransition } from '../../worktrees/session/worktree-selection-contract'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createRestoredEditorOwner(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'setRestoredEditorOwnerMigrationPending' | 'reparentRestoredEditorFileOwner'> {
  return {
    setRestoredEditorOwnerMigrationPending: (fileId, pending) => {
      let changed = false
      set((s) => {
        const next = updateEditorBuffer(s, fileId, { pendingOwnerMigration: pending || undefined })
        changed = next !== s
        return next
      })
      return changed
    },

    reparentRestoredEditorFileOwner: (args) => {
      let result: RestoredEditorOwnerResult = { ok: false, reason: 'stale' }
      const projectReparent = buildRestoredEditorOwnerTransition(args, (next) => {
        result = next
      })
      const initialSource = get().openFiles.find((file) => file.id === args.fileId)
      const activatesTargetWorkspace = Boolean(
        initialSource &&
        get().activeWorktreeId === initialSource.worktreeId &&
        get().activeFileId === initialSource.id
      )
      const isRestored = activatesTargetWorkspace && takeRestoredActiveEditor(args.fileId)
      const openTarget = (stateTransition: ActiveWorktreeStateTransition): void => {
        const open = () =>
          get().setActiveWorktree(args.targetWorktreeId, args.targetExecutionHostId, {
            stateTransition
          })
        if (isRestored) {
          runAsAutomaticWorkspaceOpen(open)
        } else {
          open()
        }
      }
      const moveHere = (): void => {
        if (activatesTargetWorkspace) {
          openTarget(projectReparent)
        } else {
          set((state) => projectReparent(state).patch)
        }
      }
      // Main moves the tabs and its frame rekeys the content.
      const sent = reparentRestoredEditorThroughLayoutOwner(
        set,
        get,
        args,
        activatesTargetWorkspace ? openTarget : null,
        moveHere
      )
      if (sent) {
        return sent
      }
      moveHere()
      return result
    }
  }
}
