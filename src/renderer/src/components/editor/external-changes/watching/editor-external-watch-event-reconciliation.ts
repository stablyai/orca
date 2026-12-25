import { useAppStore } from '@/store'
import { externalChangePathKeyFor } from '@/store/slices/editor/buffers/editor-buffer-identity'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { canAutoSaveOpenFile } from '@/components/editor/autosave/editor-autosave'
import {
  indexEditorExternalWatchBatchPaths,
  type EditorExternalWatchBatchPathIndex
} from '@/components/editor/external-changes/editor-external-watch-path-index'
import { getRecentSelfWrite } from '@/components/editor/external-changes/editor-self-write-registry'
import {
  hasActiveEditorPathMoves,
  isActiveMoveSourcePath
} from '@/lib/editor/file-operations/editor-path-move-inflight'
import { lazyWorktreeHostIgnoresLetterCase } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '../../../../runtime/files/watching/worktree-file-change-event'
import {
  getLocalWindowsWslAliasOption,
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleEditorChangedOnDiskMark,
  scheduleEditorSelfMoveEchoVerification,
  scheduleSelfWriteAwareEditorExternalReload,
  type EditorExternalWatchNotification
} from './editor-external-watch-disk-verification'
import {
  hasPendingEditTabProbe,
  reconcileEditorTabsAfterOverflow,
  settleCaseOnlyRenamedTabs,
  settleTabsBelowChangedFolder,
  supersedeOverflowProbesForBatch
} from './editor-external-watch-overflow'
import { hasRenameCorrelatedCreate } from './editor-external-watch-rename-correlation'
import { WATCH_BATCH_INTERVAL_MS } from '../../../../../../shared/file-watch/filesystem-watch-batch-window'

// Debounce macOS atomic delete/create halves for two batch intervals plus stat jitter, allowing recreation to cancel the tombstone.
export const EXTERNAL_MUTATION_DEBOUNCE_MS = WATCH_BATCH_INTERVAL_MS * 2 + 50

type PendingDelete = {
  fileId: string
  /** Absent below a deleted folder: that batch's shared timer settles the tab from disk. */
  timer?: ReturnType<typeof setTimeout>
}

export function buildEditorExternalWatchEventHandler(
  // Why: several workspaces can share one root (two folder workspaces on a directory); each reconciles its own tabs.
  findTargets: (
    worktreePath: string,
    runtimeEnvironmentId: string | null,
    connectionId: string | undefined
  ) => EditorExternalWatchTarget | readonly EditorExternalWatchTarget[] | undefined,
  withLinkEvents?: (payload: FsChangedPayload, runtimeId: string | null) => FsChangedPayload
): {
  handleFsChanged: (
    payload: FsChangedPayload,
    runtimeEnvironmentId?: string | null,
    onlyTarget?: EditorExternalWatchTarget
  ) => void
  /** A single-file watch's change: only its tab reconciles, without workspace consumers or link copies. */
  reconcileFileWatch: (payload: FsChangedPayload, target: EditorExternalWatchTarget) => void
  dispose: () => void
} {
  const pendingDeletes = new Map<string, PendingDelete>()
  const folderDeleteTimers = new Set<ReturnType<typeof setTimeout>>()
  const clearPendingDelete = (key: string): void => {
    clearTimeout(pendingDeletes.get(key)?.timer)
    pendingDeletes.delete(key)
  }
  const pendingKey = (target: EditorExternalWatchTarget, absolutePath: string): string =>
    `${target.worktreeId}::${target.runtimeEnvironmentId ?? 'client'}::${
      target.documentPath !== undefined
        ? externalChangePathKeyFor(target.worktreePath)(target.documentPath)
        : absolutePath
    }`

  const handleFsChanged = (
    payload: FsChangedPayload,
    runtimeEnvironmentId: string | null = null,
    onlyTarget?: EditorExternalWatchTarget
  ): void => {
    // Why: a re-watch resync is about one workspace; fanning it out would clear another's marks and reload its tabs.
    const found =
      onlyTarget ?? findTargets(payload.worktreePath, runtimeEnvironmentId, payload.connectionId)
    const targets = !found ? [] : 'worktreeId' in found ? [found] : found
    if (targets.length === 0) {
      return
    }
    // Why: this app-level hook owns watcher subscriptions; other consumers listen here so they don't fight over watch/unwatch ownership.
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent<WorktreeFileChangeEventDetail>(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
          detail: { payload, runtimeEnvironmentId: targets[0].runtimeEnvironmentId }
        })
      )
    }
    // Why only for tabs: link copies serve tabs keyed by a link; other consumers track real paths.
    const reconciled = withLinkEvents?.(payload, runtimeEnvironmentId) ?? payload
    for (const target of targets) {
      reconcileTarget(reconciled, target)
    }
  }

  // Why: a folder delete says nothing about files below it on its own (it may be swapped back), so the disk decides after the debounce.
  const scheduleFolderDeleteSettle = (
    target: EditorExternalWatchTarget,
    belowDeletedFolders: EditorExternalWatchBatchPathIndex['openEditorsBelowDeletedFolders']
  ): void => {
    const pending = new Map<string, PendingDelete>()
    for (const { file, normalizedDeletePath } of belowDeletedFolders) {
      const key = pendingKey(target, normalizedDeletePath)
      // Why: a file's own pending delete (or an earlier folder's) already decides this tab.
      if (
        file.mode === 'edit' &&
        !pendingDeletes.has(key) &&
        !isActiveMoveSourcePath(target.worktreeId, target.runtimeEnvironmentId, file.filePath)
      ) {
        const entry = { fileId: file.id }
        pendingDeletes.set(key, entry)
        pending.set(key, entry)
      }
    }
    if (pending.size === 0) {
      return
    }
    const timer = setTimeout(() => {
      folderDeleteTimers.delete(timer)
      const fileIds = new Set<string>()
      for (const [key, entry] of pending) {
        // A file create or a newer own delete replaced the entry and owns the tab now.
        if (pendingDeletes.get(key) === entry) {
          pendingDeletes.delete(key)
          fileIds.add(entry.fileId)
        }
      }
      const files = useAppStore.getState().openFiles.filter((file) => fileIds.has(file.id))
      if (files.length > 0) {
        settleTabsBelowChangedFolder(target, files)
      }
    }, EXTERNAL_MUTATION_DEBOUNCE_MS)
    folderDeleteTimers.add(timer)
  }

  const reconcileTarget = (payload: FsChangedPayload, target: EditorExternalWatchTarget): void => {
    // Why: one batch index keeps local WSL alias normalization out of event×tab loops.
    const openFilesAtStart = useAppStore.getState().openFiles
    const batchPaths = indexEditorExternalWatchBatchPaths(payload, openFilesAtStart, {
      worktreeId: target.worktreeId,
      worktreePath: target.worktreePath,
      runtimeEnvironmentId: target.runtimeEnvironmentId,
      documentPath: target.documentPath,
      ignoresLetterCase: lazyWorktreeHostIgnoresLetterCase(target.worktreeId, target.worktreePath),
      ...getLocalWindowsWslAliasOption(target)
    })
    supersedeOverflowProbesForBatch(batchPaths, openFilesAtStart)
    const createOrUpdatePaths = batchPaths.createOrUpdatePaths
    for (const createdPath of createOrUpdatePaths.keys()) {
      clearPendingDelete(pendingKey(target, createdPath))
    }

    const deletedOpenEditorsRaw = batchPaths.deletedOpenEditors
    // Only pay the per-id lookup to suppress a move's own source-delete while a move is live; otherwise the batch stays O(deletes).
    const deletedOpenEditors = hasActiveEditorPathMoves()
      ? deletedOpenEditorsRaw.filter(
          ({ file }) =>
            !isActiveMoveSourcePath(target.worktreeId, target.runtimeEnvironmentId, file.filePath)
        )
      : deletedOpenEditorsRaw
    const deletedOpenEditorIds = deletedOpenEditors.map(({ file }) => file.id)
    const hasPairedCreate =
      deletedOpenEditorIds.length > 0 &&
      hasRenameCorrelatedCreate(payload, target.worktreeId, deletedOpenEditorIds, openFilesAtStart)
    if (deletedOpenEditorIds.length > 0) {
      if (hasPairedCreate) {
        const setExternalMutation = useAppStore.getState().setExternalMutation
        for (const fileId of deletedOpenEditorIds) {
          setExternalMutation(fileId, 'renamed')
        }
      } else {
        for (const { file, normalizedDeletePath } of deletedOpenEditors) {
          // Why: only edit tabs get the mark; a markdown preview shares the path key and would replace its source's timer.
          if (file.mode !== 'edit') {
            continue
          }
          const key = pendingKey(target, normalizedDeletePath)
          clearPendingDelete(key)
          const timer = setTimeout(() => {
            pendingDeletes.delete(key)
            // Why: the debounce window lets the tab close or leave edit mode, so re-check before writing to avoid tombstoning a stale tab.
            const state = useAppStore.getState()
            const stillEditing = state.openFiles.some(
              (candidate) => candidate.id === file.id && candidate.mode === 'edit'
            )
            if (stillEditing) {
              state.setExternalMutation(file.id, 'deleted')
            }
          }, EXTERNAL_MUTATION_DEBOUNCE_MS)
          pendingDeletes.set(key, { fileId: file.id, timer })
        }
      }
    }
    if (batchPaths.caseOnlyRenamedEditors.length > 0) {
      settleCaseOnlyRenamedTabs(target, batchPaths.caseOnlyRenamedEditors)
    }
    if (batchPaths.openEditorsBelowDeletedFolders.length > 0) {
      scheduleFolderDeleteSettle(target, batchPaths.openEditorsBelowDeletedFolders)
    }

    // Why: a reappearing file clears deleted/renamed tombstones, but a changed mark resolves only through reload/save.
    if (createOrUpdatePaths.size > 0 || batchPaths.hasFolderCreates) {
      const state = useAppStore.getState()
      const belowCreatedFolder: OpenFile[] = []
      for (const file of state.openFiles) {
        if (
          file.worktreeId !== target.worktreeId ||
          getOpenFileRuntimeOwner(file) !== target.runtimeEnvironmentId ||
          (file.mode !== 'edit' && file.mode !== 'markdown-preview')
        ) {
          continue
        }
        const isMarkedGone =
          file.externalMutation === 'deleted' || file.externalMutation === 'renamed'
        if (isMarkedGone && batchPaths.matchesCreateOrUpdate(file)) {
          state.setExternalMutation(file.id, null)
        } else if (
          // Why: a folder moved back reports only its own create; an in-flight answer may predate it.
          batchPaths.hasFolderCreates &&
          (isMarkedGone || hasPendingEditTabProbe(file.id)) &&
          batchPaths.isBelowCreatedFolder(file)
        ) {
          belowCreatedFolder.push(file)
        }
      }
      if (belowCreatedFolder.length > 0) {
        settleTabsBelowChangedFolder(target, belowCreatedFolder)
      }
    }

    if (payload.events.some((event) => event.kind === 'overflow')) {
      reconcileEditorTabsAfterOverflow(target, payload.resync === true)
      return
    }
    if (batchPaths.changes.length === 0) {
      return
    }

    for (const change of batchPaths.changes) {
      const matching = batchPaths.matchingOpenFiles(change)
      // Allocate notifications only after matching an open file; most watched paths have none.
      if (matching.length === 0 && !batchPaths.hasCombinedDiffConsumer) {
        continue
      }
      const notification: EditorExternalWatchNotification = {
        worktreeId: target.worktreeId,
        worktreePath: target.worktreePath,
        relativePath: change.relativePath,
        runtimeEnvironmentId: target.runtimeEnvironmentId,
        documentPath: target.documentPath,
        ...getLocalWindowsWslAliasOption(target)
      }
      Object.defineProperty(notification, 'indexedOpenFiles', {
        value: {
          matches: (openFiles: OpenFile[]) => batchPaths.matchingOpenFiles(change, openFiles)
        }
      })
      if (matching.length === 0) {
        scheduleDebouncedEditorExternalReload(notification)
        continue
      }
      const dirtyMatches = matching.filter((file) => file.isDirty)
      if (dirtyMatches.length > 0) {
        const dirtyIds = dirtyMatches
          .filter((file) => canAutoSaveOpenFile(file))
          .map((file) => file.id)
        let isSelfMoveEcho = false
        if (dirtyMatches.some((file) => file.pendingSelfMoveEcho)) {
          const normalizedAbsolutePath = normalizeRuntimePathForComparison(change.absolutePath)
          isSelfMoveEcho = dirtyMatches.some(
            (file) =>
              file.pendingSelfMoveEcho &&
              normalizeRuntimePathForComparison(file.pendingSelfMoveEcho.targetPath) ===
                normalizedAbsolutePath
          )
        }
        if (isSelfMoveEcho) {
          scheduleEditorSelfMoveEchoVerification(target, dirtyIds, true)
        } else {
          scheduleEditorChangedOnDiskMark(target, notification, dirtyIds)
        }
        if (dirtyMatches.length === matching.length) {
          if (batchPaths.hasCombinedDiffConsumer) {
            scheduleDebouncedEditorExternalReload(notification)
          }
          continue
        }
      }
      // Why: a tab matched under another spelling stamped its own save with its own path.
      const recentSelfWrite =
        getRecentSelfWrite(change.absolutePath, target.runtimeEnvironmentId) ??
        getRecentSelfWrite(matching[0].filePath, target.runtimeEnvironmentId)
      if (recentSelfWrite) {
        scheduleSelfWriteAwareEditorExternalReload(
          target,
          notification,
          matching[0],
          recentSelfWrite
        )
        continue
      }
      scheduleDebouncedEditorExternalReload(notification)
    }
  }

  const dispose = (): void => {
    pendingDeletes.forEach((pending) => clearTimeout(pending.timer))
    pendingDeletes.clear()
    folderDeleteTimers.forEach((timer) => clearTimeout(timer))
    folderDeleteTimers.clear()
  }

  return { handleFsChanged, reconcileFileWatch: reconcileTarget, dispose }
}
