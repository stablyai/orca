import { useAppStore } from '@/store/index'
import { basename } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { isPathInsideOrEqual } from '../../../../../shared/file-access/cross-platform-path'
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
      // The closed tab's id names its old path; reopening resolves a fresh one.
      const { reopenId: _reopenId, ...moved } = snapshot
      return {
        ...moved,
        filePath,
        relativePath: getUpdatedRelativePath({
          filePath: snapshot.filePath,
          relativePath: snapshot.relativePath,
          worktreeId: snapshot.worktreeId,
          updatedPath: filePath,
          initiatingWorktreeId: worktreeId,
          initiatingWorktreePath: worktreePath
        }),
        ...(snapshot.mode === 'edit' ? { language: detectLanguage(basename(filePath)) } : {})
      }
    })
  )
}
