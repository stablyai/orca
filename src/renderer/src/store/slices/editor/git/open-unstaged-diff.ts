import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'
import type { DiffSource } from '../../../../../../shared/editor/views/editor-tab-view-types'
import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'
import { stagedRenameSource } from '../../../../../../shared/git/status/git-status-staged-rename-source'
import { buildDiffEditorFileId, withDiffContentReloadRequest } from '../file-ids/editor-file-ids'
import { editorOpenOwner, qualifyEditorContentId } from './editor-open-owner'
import {
  buildEditorActiveResult,
  resolveEditorOpenTargetGroupId
} from '../tabs/editor-open-target-group'
import { resolveEditorPreviewIntent } from '../tabs/editor-preview-tab-setting'
import {
  getReplaceablePreviewFileId,
  openWorkspaceEditorItem,
  removeEditorStateForReplacedPreview,
  replacesShownPreview
} from '../tabs/workspace-editor-item'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createOpenUnstagedDiff(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openDiff'> {
  return {
    openDiff: (worktreeId, filePath, relativePath, language, staged, options) => {
      const placementId = options?.placementWorkspaceId ?? worktreeId
      const intent = editorPlacementIntent(get, placementId, {
        action: 'openDiff',
        args: [worktreeId, filePath, relativePath, language, staged, options]
      })
      const isPreview = resolveEditorPreviewIntent(get(), options?.preview)
      let selection = options?.selection
      let editorItemTargetGroupId = options?.targetGroupId
      let editorItemFileId = ''
      set((s) => {
        const contentOwner = editorOpenOwner(s, worktreeId, options)
        const { runtimeEnvironmentId } = contentOwner
        const diffSource: DiffSource = staged ? 'staged' : 'unstaged'
        let branchOldPath = options?.oldPath
        // Callers such as `orca file diff --staged` may omit oldPath; the held status supplies it.
        if (staged && !branchOldPath) {
          const heldPath = normalizeRelativePath(relativePath, filePath)
          branchOldPath = stagedRenameSource(
            s.gitStatusByWorktree[worktreeId]?.find(
              (entry) => entry.area === 'staged' && entry.path === heldPath
            )
          )
        }
        const id = qualifyEditorContentId(
          buildDiffEditorFileId(
            worktreeId,
            diffSource,
            relativePath,
            runtimeEnvironmentId,
            options?.stagedInSubmodule
          ),
          undefined,
          contentOwner.operationProvenance?.generation.route.executionHostId ?? undefined
        )
        intent.register(id)
        editorItemFileId = id
        const targetGroupId =
          resolveEditorOpenTargetGroupId(s, placementId, options?.targetGroupId) ?? undefined
        editorItemTargetGroupId = targetGroupId
        const existing = s.openFiles.find((f) => f.id === id)
        // An unselected open would leave the group on a neighbor once its shown preview is gone.
        if (
          selection === 'none' &&
          isPreview &&
          !existing &&
          replacesShownPreview(s, placementId, targetGroupId)
        ) {
          selection = 'background'
        }
        const activeResult = selection === 'none' ? {} : buildEditorActiveResult(s, placementId, id)
        if (existing) {
          const updatedPreview = isPreview ? existing.isPreview : false
          const reopenedDiff = withDiffContentReloadRequest({
            ...existing,
            mode: 'diff' as const,
            diffSource,
            branchOldPath,
            stagedInSubmodule: options?.stagedInSubmodule,
            conflict: undefined,
            skippedConflicts: undefined,
            conflictReview: undefined,
            isPreview: updatedPreview,
            ...contentOwner
          })
          return {
            openFiles: s.openFiles.map((f) => (f.id === id ? reopenedDiff : f)),
            ...activeResult
          }
        }
        const newFile: OpenFile = {
          id,
          filePath,
          relativePath,
          worktreeId,
          language,
          isDirty: false,
          mode: 'diff',
          diffSource,
          branchOldPath,
          stagedInSubmodule: options?.stagedInSubmodule,
          conflict: undefined,
          skippedConflicts: undefined,
          conflictReview: undefined,
          isPreview: isPreview || undefined,
          ...contentOwner
        }
        if (isPreview) {
          const replaceablePreviewId = getReplaceablePreviewFileId(s, placementId, targetGroupId)
          const replaceablePreviewIndex = s.openFiles.findIndex(
            (file) => file.id === replaceablePreviewId
          )
          if (replaceablePreviewIndex !== -1) {
            return {
              openFiles: s.openFiles.map((file, index) =>
                index === replaceablePreviewIndex ? newFile : file
              ),
              ...removeEditorStateForReplacedPreview(s, s.openFiles[replaceablePreviewIndex], id),
              ...activeResult
            }
          }
        }
        return {
          openFiles: [...s.openFiles, newFile],
          ...activeResult
        }
      })
      intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          editorItemFileId,
          placementId,
          relativePath,
          'diff',
          isPreview,
          editorItemTargetGroupId,
          selection
        )
      )
    }
  }
}
