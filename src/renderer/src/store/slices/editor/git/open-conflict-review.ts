import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import { buildEditorActiveResult } from '../tabs/editor-open-target-group'
import type { EditorSlice } from '../types/editor-slice'
import { joinGitFilePath } from '@/lib/path'
import type { OpenFile } from '../types/open-file'
import type { ConflictReviewState } from '../../../../../../shared/editor/views/editor-tab-view-types'
import { toOpenConflictMetadata } from './git-status-reconciliation'
import { openWorkspaceEditorItem } from '../tabs/workspace-editor-item'
import { noteUserFilePick } from '@/lib/workspace/activation/workspace-switch-user-act'
import { resolveEditorFileIdForOwner } from '../file-ids/editor-file-ids'
import { editorOpenOwner, qualifyEditorContentId } from './editor-open-owner'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createOpenConflictReview(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openConflictReviewFile' | 'openConflictReview'> {
  return {
    openConflictReviewFile: (reviewFileId, worktreeId, worktreePath, entry, language) => {
      const absolutePath = joinGitFilePath(worktreePath, entry.path)
      const reviewTab = Object.values(get().unifiedTabsByWorktree ?? {})
        .flat()
        .find((tab) => tab.entityId === reviewFileId && tab.contentType === 'conflict-review')
      const placementId = reviewTab?.worktreeId ?? worktreeId
      const intent = editorPlacementIntent(get, placementId)
      let openedConflictFile = true
      let conflictFileId = absolutePath
      set((s) => {
        const reviewFile = s.openFiles.find((file) => file.id === reviewFileId)
        const contentOwner = reviewFile
          ? {
              runtimeEnvironmentId: reviewFile.runtimeEnvironmentId,
              operationProvenance: reviewFile.operationProvenance,
              externalSshTargetId: reviewFile.externalSshTargetId
            }
          : editorOpenOwner(s, worktreeId)
        const { runtimeEnvironmentId } = contentOwner
        // Why: a server's file is open under its owned id; looking up the bare path would open a second copy.
        const fileId = resolveEditorFileIdForOwner(
          s,
          absolutePath,
          worktreeId,
          runtimeEnvironmentId,
          ['edit']
        )
        conflictFileId = fileId
        intent.register(fileId)
        const existing = s.openFiles.find((f) => f.id === fileId)
        const conflict = toOpenConflictMetadata(entry, existing)
        const nextTracked =
          entry.conflictStatus === 'unresolved' && entry.conflictKind
            ? {
                ...s.trackedConflictPathsByWorktree[worktreeId],
                [entry.path]: entry.conflictKind
              }
            : s.trackedConflictPathsByWorktree[worktreeId]

        // Why: a file resolved and staged outside Orca has no conflict metadata but is still a review row.
        if (
          !conflict &&
          (entry.status === 'deleted' ||
            !reviewFile?.conflictReview?.entries.some(
              (snapshotEntry) => snapshotEntry.path === entry.path
            ))
        ) {
          openedConflictFile = false
          return s
        }

        const nextOpenFiles = existing
          ? s.openFiles.map((f) =>
              f.id === fileId
                ? {
                    ...f,
                    mode: 'edit' as const,
                    language,
                    relativePath: entry.path,
                    filePath: absolutePath,
                    conflict,
                    diffSource: undefined,
                    skippedConflicts: undefined,
                    conflictReview: undefined
                  }
                : f.id === reviewFileId && f.conflictReview
                  ? {
                      ...f,
                      conflictReview: {
                        ...f.conflictReview,
                        selectedFileId: fileId
                      }
                    }
                  : f
            )
          : [
              ...s.openFiles.map((f) =>
                f.id === reviewFileId && f.conflictReview
                  ? {
                      ...f,
                      conflictReview: {
                        ...f.conflictReview,
                        selectedFileId: fileId
                      }
                    }
                  : f
              ),
              {
                id: fileId,
                filePath: absolutePath,
                relativePath: entry.path,
                worktreeId,
                language,
                isDirty: false,
                mode: 'edit' as const,
                conflict,
                ...contentOwner
              }
            ]

        return {
          openFiles: nextOpenFiles,
          activeFileId: reviewFileId,
          activeTabType: 'editor',
          activeFileIdByWorktree: { ...s.activeFileIdByWorktree, [placementId]: reviewFileId },
          activeTabTypeByWorktree: { ...s.activeTabTypeByWorktree, [placementId]: 'editor' },
          trackedConflictPathsByWorktree:
            nextTracked === s.trackedConflictPathsByWorktree[worktreeId]
              ? s.trackedConflictPathsByWorktree
              : { ...s.trackedConflictPathsByWorktree, [worktreeId]: nextTracked }
        }
      })

      // Why: nothing was added to openFiles, so a workspace tab would point at nothing.
      if (!openedConflictFile) {
        intent.finish(null)
        return
      }
      // Conflict files need backing editor tabs for save/close. The review stays selected: main draws a
      // new tab later, so selecting it would leave the review after the activation below.
      noteUserFilePick(conflictFileId)
      const conflictTabId = intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          conflictFileId,
          placementId,
          entry.path,
          'editor',
          undefined,
          reviewTab?.groupId,
          reviewTab ? 'none' : 'focus'
        )
      )
      if (reviewTab) {
        // The next preview would replace this file's tab and empty the review.
        get().makePreviewFilePermanent(conflictFileId, conflictTabId ?? undefined)
        get().activateTab?.(reviewTab.id)
      }
    },

    // Snapshot entries/time keeps conflict review stable across status polls.
    openConflictReview: (worktreeId, worktreePath, entries, source, options) => {
      const placementId = options?.placementWorkspaceId ?? worktreeId
      const intent = editorPlacementIntent(get, placementId)
      const contentOwner = editorOpenOwner(get(), worktreeId, options)
      const id = qualifyEditorContentId(
        `${worktreeId}::conflict-review`,
        contentOwner.runtimeEnvironmentId,
        contentOwner.operationProvenance?.generation.route.executionHostId ?? undefined
      )
      set((s) => {
        intent.register(id)
        const conflictReview: ConflictReviewState = {
          source,
          snapshotTimestamp: Date.now(),
          entries
        }
        const existing = s.openFiles.find((f) => f.id === id)

        if (existing) {
          return {
            openFiles: s.openFiles.map((f) =>
              f.id === id
                ? {
                    ...f,
                    mode: 'conflict-review' as const,
                    relativePath: 'Conflict Review',
                    filePath: worktreePath,
                    language: 'plaintext',
                    conflictReview,
                    conflict: undefined,
                    skippedConflicts: undefined
                  }
                : f
            ),
            ...buildEditorActiveResult(s, placementId, id)
          }
        }

        const newFile: OpenFile = {
          id,
          filePath: worktreePath,
          relativePath: 'Conflict Review',
          worktreeId,
          language: 'plaintext',
          isDirty: false,
          mode: 'conflict-review',
          conflictReview,
          ...contentOwner
        }

        return {
          openFiles: [...s.openFiles, newFile],
          ...buildEditorActiveResult(s, placementId, id)
        }
      })
      intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          id,
          placementId,
          'Conflict Review',
          'conflict-review',
          false,
          options?.targetGroupId
        )
      )
    }
  }
}
