import { useAppStore } from '@/store'
import { externalChangePathKeyFor } from '@/store/slices/editor/buffers/editor-buffer-identity'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import {
  indexEditorExternalWatchBatchPaths,
  type EditorExternalWatchBatchPathIndex
} from '@/components/editor/external-changes/editor-external-watch-path-index'
import {
  hasActiveEditorPathMoves,
  isActiveMoveSourcePath
} from '@/lib/editor/file-operations/editor-path-move-inflight'
import { followsWorkingFileMove } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import { lazyWorktreeHostIgnoresLetterCase } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '../../../../runtime/files/watching/worktree-file-change-event'
import {
  getLocalWindowsWslAliasOption,
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from '@/lib/editor/external-changes/watching/editor-external-watch-targets'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleEditorChangedOnDiskMark,
  scheduleEditorSelfMoveEchoVerification,
  type EditorExternalWatchNotification
} from './editor-external-watch-disk-verification'
import { scheduleCleanTabReloads } from './editor-external-watch-clean-tab-reloads'
import {
  hasPendingEditTabProbe,
  reconcileEditorTabsAfterOverflow,
  settleDeletedTabs,
  settleTabsWithoutOwnEvent,
  supersedeOverflowProbesForBatch,
  takesDeletedMark
} from './editor-external-watch-overflow'
import { hasRenameCorrelatedCreate } from './editor-external-watch-rename-correlation'
import { WATCH_BATCH_INTERVAL_MS } from '#shared/file-watch/filesystem-watch-batch-window'

function isTargetList(
  found: EditorExternalWatchTarget | readonly EditorExternalWatchTarget[] | undefined
): found is readonly EditorExternalWatchTarget[] {
  return Array.isArray(found)
}

// Debounce macOS atomic delete/create halves for two batch intervals plus stat jitter, allowing recreation to cancel the tombstone.
export const EXTERNAL_MUTATION_DEBOUNCE_MS = WATCH_BATCH_INTERVAL_MS * 2 + 50

type PendingDelete = {
  fileIds: readonly string[]
  /** Absent below a deleted folder: that batch's shared timer settles the tab from disk. */
  timer?: ReturnType<typeof setTimeout>
}

/** Only pay the per-id lookup to suppress a move's own source-delete while a move is live; otherwise the batch stays O(deletes). */
function withoutOwnMoveSources(
  target: EditorExternalWatchTarget,
  deletedEditors: EditorExternalWatchBatchPathIndex['deletedOpenEditors']
): EditorExternalWatchBatchPathIndex['deletedOpenEditors'] {
  return hasActiveEditorPathMoves()
    ? deletedEditors.filter(
        ({ file }) =>
          !isActiveMoveSourcePath(target.worktreeId, target.runtimeEnvironmentId, file.filePath)
      )
    : deletedEditors
}

/** Why: a reappearing file clears deleted/renamed tombstones, but a changed mark resolves only through reload/save. */
function clearMarksOfReturnedFiles(
  target: EditorExternalWatchTarget,
  batchPaths: EditorExternalWatchBatchPathIndex
): void {
  if (batchPaths.createOrUpdatePaths.size === 0 && !batchPaths.hasFolderCreates) {
    return
  }
  const state = useAppStore.getState()
  const belowCreatedFolder: OpenFile[] = []
  for (const file of state.openFiles) {
    if (
      file.worktreeId !== target.worktreeId ||
      getOpenFileRuntimeOwner(file) !== target.runtimeEnvironmentId ||
      !followsWorkingFileMove(file)
    ) {
      continue
    }
    const isMarkedGone = file.externalMutation === 'deleted' || file.externalMutation === 'renamed'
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
    settleTabsWithoutOwnEvent(target, belowCreatedFolder)
  }
}

/** Unsaved tabs of a changed file are marked, clean ones reload; a combined diff reloads also without an open tab. */
function reconcileChangedFile(
  target: EditorExternalWatchTarget,
  batchPaths: EditorExternalWatchBatchPathIndex,
  change: EditorExternalWatchBatchPathIndex['changes'][number]
): void {
  const matching = batchPaths.matchingOpenFiles(change)
  // Allocate notifications only after matching an open file; most watched paths have none.
  if (matching.length === 0 && !batchPaths.hasCombinedDiffConsumer) {
    return
  }
  const notification = changeNotification(target, batchPaths, change)
  if (matching.length === 0) {
    scheduleDebouncedEditorExternalReload(notification)
    return
  }
  const dirtyMatches = matching.filter((file) => file.isDirty)
  if (dirtyMatches.length > 0) {
    const dirtyIds = dirtyMatches.filter((file) => canAutoSaveOpenFile(file)).map((file) => file.id)
    if (isSelfMoveEcho(dirtyMatches, change.absolutePath)) {
      scheduleEditorSelfMoveEchoVerification(target, dirtyIds, true)
    } else {
      scheduleEditorChangedOnDiskMark(target, notification, dirtyIds)
    }
  }
  if (dirtyMatches.length < matching.length) {
    scheduleCleanTabReloads(target, notification, matching)
  } else if (batchPaths.hasCombinedDiffConsumer) {
    scheduleDebouncedEditorExternalReload(notification)
  }
}

function changeNotification(
  target: EditorExternalWatchTarget,
  batchPaths: EditorExternalWatchBatchPathIndex,
  change: EditorExternalWatchBatchPathIndex['changes'][number]
): EditorExternalWatchNotification {
  const notification: EditorExternalWatchNotification = {
    worktreeId: target.worktreeId,
    worktreePath: target.worktreePath,
    relativePath: change.relativePath,
    connectionId: target.connectionId,
    runtimeEnvironmentId: target.runtimeEnvironmentId,
    access: target.access,
    documentPath: target.documentPath,
    ...getLocalWindowsWslAliasOption(target)
  }
  Object.defineProperty(notification, 'indexedOpenFiles', {
    value: {
      matches: (openFiles: OpenFile[]) => batchPaths.matchingOpenFiles(change, openFiles)
    }
  })
  return notification
}

function isSelfMoveEcho(dirtyFiles: OpenFile[], changedPath: string): boolean {
  if (!dirtyFiles.some((file) => file.pendingSelfMoveEcho)) {
    return false
  }
  const normalizedChangedPath = normalizeRuntimePathForComparison(changedPath)
  return dirtyFiles.some(
    (file) =>
      file.pendingSelfMoveEcho &&
      normalizeRuntimePathForComparison(file.pendingSelfMoveEcho.targetPath) ===
        normalizedChangedPath
  )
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
  let overflowCount = 0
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
  /** A file can be open in a tab and as a diff; both wait for the one pending delete of its path. */
  const tabsByPendingKey = (
    target: EditorExternalWatchTarget,
    deletedEditors: EditorExternalWatchBatchPathIndex['deletedOpenEditors']
  ): Map<string, EditorExternalWatchBatchPathIndex['deletedOpenEditors'][number][]> =>
    Map.groupBy(
      deletedEditors.filter(({ file }) => takesDeletedMark(file)),
      ({ normalizedDeletePath }) => pendingKey(target, normalizedDeletePath)
    )

  const handleFsChanged = (
    payload: FsChangedPayload,
    runtimeEnvironmentId: string | null = null,
    onlyTarget?: EditorExternalWatchTarget
  ): void => {
    // Why: a re-watch resync is about one workspace; fanning it out would clear another's marks and reload its tabs.
    const found =
      onlyTarget ?? findTargets(payload.worktreePath, runtimeEnvironmentId, payload.connectionId)
    const targets = isTargetList(found) ? found : found ? [found] : []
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
    for (const [key, tabs] of tabsByPendingKey(target, belowDeletedFolders)) {
      // Why: a file's own pending delete (or an earlier folder's) already decides these tabs.
      if (
        !pendingDeletes.has(key) &&
        !isActiveMoveSourcePath(
          target.worktreeId,
          target.runtimeEnvironmentId,
          tabs[0].file.filePath
        )
      ) {
        const entry = { fileIds: tabs.map(({ file }) => file.id) }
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
          entry.fileIds.forEach((fileId) => fileIds.add(fileId))
        }
      }
      const files = useAppStore.getState().openFiles.filter((file) => fileIds.has(file.id))
      if (files.length > 0) {
        settleTabsWithoutOwnEvent(target, files)
      }
    }, EXTERNAL_MUTATION_DEBOUNCE_MS)
    folderDeleteTimers.add(timer)
  }

  /** Marks the file's tabs as deleted, unless the file comes back within the debounce. */
  const scheduleDeletedMark = (
    target: EditorExternalWatchTarget,
    key: string,
    fileIds: readonly string[]
  ): void => {
    clearPendingDelete(key)
    const overflowsBefore = overflowCount
    const timer = setTimeout(() => {
      pendingDeletes.delete(key)
      // Why: the debounce window lets a tab close or leave edit mode, so re-check before writing to avoid tombstoning a stale tab.
      const state = useAppStore.getState()
      const files = state.openFiles.filter(
        (file) => fileIds.includes(file.id) && takesDeletedMark(file)
      )
      // Why: an overflow may have dropped the create that would have cancelled this mark.
      if (overflowCount !== overflowsBefore) {
        settleDeletedTabs(target, files)
        return
      }
      for (const file of files) {
        state.setExternalMutation(file.id, 'deleted')
      }
    }, EXTERNAL_MUTATION_DEBOUNCE_MS)
    pendingDeletes.set(key, { fileIds, timer })
  }

  const markDeletedEditors = (
    payload: FsChangedPayload,
    target: EditorExternalWatchTarget,
    deletedEditors: EditorExternalWatchBatchPathIndex['deletedOpenEditors'],
    openFilesAtStart: OpenFile[]
  ): void => {
    const fileIds = deletedEditors.map(({ file }) => file.id)
    if (fileIds.length === 0) {
      return
    }
    if (hasRenameCorrelatedCreate(payload, target.worktreeId, fileIds, openFilesAtStart)) {
      const { setExternalMutation } = useAppStore.getState()
      for (const fileId of fileIds) {
        setExternalMutation(fileId, 'renamed')
      }
      return
    }
    for (const [key, tabs] of tabsByPendingKey(target, deletedEditors)) {
      scheduleDeletedMark(
        target,
        key,
        tabs.map(({ file }) => file.id)
      )
    }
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
    for (const createdPath of batchPaths.createOrUpdatePaths.keys()) {
      clearPendingDelete(pendingKey(target, createdPath))
    }
    const deletedEditors = withoutOwnMoveSources(target, batchPaths.deletedOpenEditors)
    markDeletedEditors(payload, target, deletedEditors, openFilesAtStart)
    if (batchPaths.caseOnlyRenamedEditors.length > 0) {
      settleDeletedTabs(target, batchPaths.caseOnlyRenamedEditors)
    }
    if (batchPaths.openEditorsBelowDeletedFolders.length > 0) {
      scheduleFolderDeleteSettle(target, batchPaths.openEditorsBelowDeletedFolders)
    }
    clearMarksOfReturnedFiles(target, batchPaths)

    if (payload.events.some((event) => event.kind === 'overflow')) {
      overflowCount += 1
      reconcileEditorTabsAfterOverflow(target, payload.resync === true)
      return
    }
    if (batchPaths.changes.length === 0) {
      return
    }
    for (const change of batchPaths.changes) {
      reconcileChangedFile(target, batchPaths, change)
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
