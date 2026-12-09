import { useAppStore } from '@/store/index'
import { basename } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { isPathInsideOrEqual } from '../../../../../shared/file-access/cross-platform-path'
import { buildDiffEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import { rewriteRecentlyClosedEditorTabs } from '@/store/slices/editor/closing/recently-closed-editor-tabs'
import {
  isOpenFileOnMoveOwner,
  type EditorMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import {
  computeMovedPath,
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
      // Open tabs rekey only edits and single-file staged/unstaged diffs; other tabs keep their old path.
      const followsPath =
        snapshot.mode === 'edit' ||
        (snapshot.mode === 'diff' &&
          (snapshot.diffSource === 'staged' || snapshot.diffSource === 'unstaged'))
      if (
        !followsPath ||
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
      // A diff keeps its own id shape, or reopening would reuse the id of an edit tab open at the new path.
      const { reopenId: _reopenId, ...moved } = snapshot
      return {
        ...moved,
        filePath,
        relativePath,
        ...(snapshot.mode === 'diff' && snapshot.diffSource && snapshot.reopenId
          ? {
              reopenId: buildDiffEditorFileId(
                snapshot.worktreeId,
                snapshot.diffSource,
                relativePath,
                snapshot.runtimeEnvironmentId
              )
            }
          : {}),
        ...(snapshot.mode === 'edit' ? { language: detectLanguage(basename(filePath)) } : {})
      }
    })
  )
}
