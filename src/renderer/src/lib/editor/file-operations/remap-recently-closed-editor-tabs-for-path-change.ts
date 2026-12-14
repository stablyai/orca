import { useAppStore } from '@/store/index'
import { basename } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { isPathInsideOrEqual } from '../../../../../shared/file-access/cross-platform-path'
import { buildDiffEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import { rewriteRecentlyClosedEditorTabs } from '@/store/slices/editor/closing/rewrite-recently-closed-editor-tabs'
import {
  isOpenFileOnMoveOwner,
  type EditorMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import {
  computeMovedPath,
  followsWorkingFileMove,
  getUpdatedRelativePath
} from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'

/** Points the reopen records under a moved path at its new place, like open tabs, so Reopen Closed Tab follows the move. */
export function remapRecentlyClosedEditorTabsForPathChange({
  fromPath,
  toPath,
  worktreePath,
  worktreeId,
  owner
}: {
  fromPath: string
  toPath: string
  worktreePath: string
  worktreeId?: string
  owner: EditorMoveOwner
}): void {
  useAppStore.setState((state) =>
    rewriteRecentlyClosedEditorTabs(state, (snapshot) => {
      if (
        !followsWorkingFileMove(snapshot) ||
        !isPathInsideOrEqual(fromPath, snapshot.filePath) ||
        !isOpenFileOnMoveOwner(state, snapshot, owner)
      ) {
        return snapshot
      }
      const filePath = computeMovedPath(fromPath, toPath, snapshot.filePath)
      const relativePath = getUpdatedRelativePath({
        filePath: snapshot.filePath,
        relativePath: snapshot.relativePath,
        worktreeId: snapshot.worktreeId,
        updatedPath: filePath,
        initiatingWorktreeId: worktreeId,
        initiatingWorktreePath: worktreePath
      })
      const moved = { ...snapshot, filePath, relativePath }
      // A diff keeps its own id shape, or reopening would reuse the id of an edit tab open at the new path.
      return snapshot.mode === 'diff'
        ? {
            ...moved,
            reopenId: buildDiffEditorFileId(
              snapshot.worktreeId,
              'unstaged',
              relativePath,
              snapshot.runtimeEnvironmentId
            )
          }
        : { ...moved, reopenId: undefined, language: detectLanguage(basename(filePath)) }
    })
  )
}
