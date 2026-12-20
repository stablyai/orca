import { useAppStore } from '@/store/index'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { basename } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { buildDiffEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import type { ClosedEditorTabSnapshot } from '@/store/slices/editor/types/open-file'
import { movedEditorPaths, type EditorPathMove } from './remap-open-editor-tabs-for-path-change'

export function remapClosedEditorTabsForPathChange(move: EditorPathMove): void {
  useAppStore.setState((state) => {
    const { followsMove, updatedPathOf, relativeOf } = movedEditorPaths(state, move)
    const history = state.recentlyClosedEditorTabsByWorktree
    const draft = recordDraft(history)
    for (const [id, stack] of Object.entries(history)) {
      let updated: ClosedEditorTabSnapshot[] | undefined
      for (const [index, file] of stack.entries()) {
        if (!followsMove(file)) {
          continue
        }
        const filePath = updatedPathOf(file)
        const relativePath = relativeOf(file, filePath)
        // Let openFile resolve the edit's owner. A diff beside it must keep its distinct ID.
        const reopenId =
          file.mode === 'diff'
            ? buildDiffEditorFileId(
                file.worktreeId,
                'unstaged',
                relativePath,
                file.runtimeEnvironmentId
              )
            : undefined
        updated ??= stack.slice()
        updated[index] = {
          ...file,
          filePath,
          relativePath,
          reopenId,
          language: detectLanguage(basename(filePath)),
          ...(file.isUntitled && file.filePath === move.fromPath
            ? { isUntitled: undefined, deleteUntouchedOnClose: undefined }
            : {})
        }
      }
      if (updated) {
        draft.set(id, updated)
      }
    }
    const next = draft.finish()
    return next === history ? state : { recentlyClosedEditorTabsByWorktree: next }
  })
}
