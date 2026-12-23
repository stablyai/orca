// Apart from the pure rekey: layout frames use that, and this reaches the RPC client.
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { renameEditorFilesThroughLayoutOwner } from '../tabs/editor-file-rename-through-layout-owner'
import { rekeyOpenFilesPatch } from './rekey-open-files-action'

export function createRekeyOpenFilesAction(
  set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'rekeyOpenFilesForPathChange'> {
  return {
    rekeyOpenFilesForPathChange: ({ rekeys, moveOperationId, renamedByMain }) => {
      if (rekeys.length === 0) {
        return { ok: true }
      }
      // Main renames the tabs, and its frame rekeys the content.

      return renameEditorFilesThroughLayoutOwner(
        set,
        get,
        rekeys,
        moveOperationId,
        rekeyOpenFilesPatch,
        renamedByMain
      )
    }
  }
}
