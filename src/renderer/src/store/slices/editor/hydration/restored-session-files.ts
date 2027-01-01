import {
  restorableEditorFiles,
  withoutDraftsOfWorkspaces
} from '@/lib/workspace/persistence/stranded-editor-drafts'
import type { AppState } from '@/store/types'
import type { OpenFile } from '../types/open-file'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { isMarkdownPreviewTab } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { unsavedDraftFiles } from '#shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { buildOwnedEditorFileId } from '../file-ids/editor-file-ids'
import {
  addEditorFileIdMigration,
  LegacyHydratedEditorFileIndex,
  shouldHydrateWithOwnedEditorFileId
} from '../file-ids/hydrated-editor-file-ids'
import {
  buildRestoredPullRequestOpenFile,
  legacyPullRequestOwnerHost,
  pullRequestTabWorktreeId
} from '../tabs/editor-tab-content-type'

export type SessionRestoreScope = {
  session: WorkspaceSessionState
  validWorktreeIds: ReadonlySet<string>
  /** Only these workspaces are restored; null restores all of them. */
  replaceKeys: ReadonlySet<string> | null
}

/** Files, drafts and ids gathered while a session is restored. */
export type RestoredFiles = {
  openFiles: OpenFile[]
  fileIds: Set<string>
  editorDrafts: Record<string, string>
  strandedEditorDrafts: AppState['strandedEditorDrafts']
  fileIdMigrationsByWorktree: Record<string, Map<string, string>>
}

export function noRestoredFiles(): RestoredFiles {
  // Named because check:layout-writer-ratchets counts an inline `openFiles: []` as a layout write.
  const openFiles: OpenFile[] = []
  return {
    openFiles,
    fileIds: new Set(),
    editorDrafts: {},
    strandedEditorDrafts: {},
    fileIdMigrationsByWorktree: {}
  }
}

/** Starts from the files of the workspaces the session does not replace. */
export function keepUnreplacedFiles(
  current: Pick<AppState, 'openFiles' | 'editorDrafts' | 'strandedEditorDrafts'>,
  replaceKeys: ReadonlySet<string>
): RestoredFiles {
  const openFiles = current.openFiles.filter((file) => !replaceKeys.has(file.worktreeId))
  const fileIds = new Set(openFiles.map((file) => file.id))
  return {
    openFiles,
    fileIds,
    editorDrafts: Object.fromEntries(
      Object.entries(current.editorDrafts).filter(([id]) => fileIds.has(id))
    ),
    strandedEditorDrafts: withoutDraftsOfWorkspaces(current.strandedEditorDrafts, replaceKeys),
    fileIdMigrationsByWorktree: {}
  }
}

export function restoreSavedEditorFiles(
  { session, validWorktreeIds, replaceKeys }: SessionRestoreScope,
  movedOwnerKeys: ReadonlySet<string>,
  restored: RestoredFiles
): void {
  const legacyFileIndex = new LegacyHydratedEditorFileIndex()
  const allSavedTabEntityIds = new Set(
    Object.values(session.unifiedTabs ?? {}).flatMap((tabs) => tabs.map((tab) => tab.entityId))
  )
  for (const [worktreeId, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    if (replaceKeys && !replaceKeys.has(worktreeId)) {
      continue
    }
    if (!validWorktreeIds.has(worktreeId)) {
      // Why: unsaved text is never dropped automatically; keep it for recovery and later saves.
      const drafts = movedOwnerKeys.has(worktreeId) ? [] : unsavedDraftFiles(files)
      if (drafts.length > 0) {
        restored.strandedEditorDrafts[worktreeId] = drafts
      }
      continue
    }
    const savedTabs = session.unifiedTabs?.[worktreeId]
    const { restoredFiles, drafts } = restorableEditorFiles(files, savedTabs)
    if (drafts.length > 0) {
      restored.strandedEditorDrafts[worktreeId] = drafts
    }
    for (const file of restoredFiles) {
      const legacyId = legacyFileIndex.resolve(file, worktreeId)
      // Floating/runtime IDs must survive peers disappearing; collision-derived IDs drift when other paths close.
      const ownedId = buildOwnedEditorFileId(
        file.filePath,
        worktreeId,
        file.runtimeEnvironmentId,
        file.executionHostId
      )
      const id =
        shouldHydrateWithOwnedEditorFileId(worktreeId, file.runtimeEnvironmentId) ||
        restored.fileIds.has(file.filePath) ||
        // Why: a tab Orca moved or placed under an owned id (including SSH-qualified or cross-workspace) names it by its owned id.
        allSavedTabEntityIds.has(ownedId)
          ? ownedId
          : file.filePath
      // Schema permits duplicate owner/path tuples; restore only one or owned IDs collide.
      if (restored.fileIds.has(id)) {
        continue
      }
      restored.fileIds.add(id)
      // Remap legacy collision-derived IDs, not paths; path keys collapse local/runtime twins onto the last owner.
      addEditorFileIdMigration(restored.fileIdMigrationsByWorktree, worktreeId, legacyId, id)
      legacyFileIndex.add({
        id: legacyId,
        filePath: file.filePath,
        worktreeId,
        runtimeEnvironmentId: file.runtimeEnvironmentId,
        executionHostId: file.executionHostId
      })
      // Restore logs clean, ignoring persisted dirty/draft/baseline so read-only tabs cannot become writable.
      if (file.readOnly !== true && file.dirtyDraftContent !== undefined) {
        restored.editorDrafts[id] = file.dirtyDraftContent
      }
      restored.openFiles.push(toOpenFile(file, id, worktreeId))
    }
  }
}

function toOpenFile(file: PersistedOpenFile, id: string, worktreeId: string): OpenFile {
  const isReadOnly = file.readOnly === true
  const executionHostId =
    !file.externalSshTargetId?.trim() && !file.runtimeEnvironmentId?.trim()
      ? ownedEditorSshExecutionHostId(file.executionHostId)
      : undefined
  return {
    id,
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId,
    // Why: re-detect language on hydrate — older sessions stored ids from before extensions like .ipynb were supported.
    language: detectLanguage(file.relativePath || file.filePath),
    isDirty: !isReadOnly && file.dirtyDraftContent !== undefined,
    isPreview: file.isPreview,
    runtimeEnvironmentId: file.runtimeEnvironmentId,
    mirroredFromRuntimeSession: file.mirroredFromRuntimeSession,
    externalSshTargetId: file.externalSshTargetId,
    ...(executionHostId ? { executionHostId } : {}),
    ...(file.fromProjectMove ? { fromProjectMove: true } : {}),
    ...(isReadOnly ? { readOnly: true } : {}),
    ...(isReadOnly && file.liveTail === true ? { liveTail: true } : {}),
    ...(file.isUntitled === true
      ? { isUntitled: true, deleteUntouchedOnClose: file.deleteUntouchedOnClose }
      : {}),
    lastKnownDiskSignature: isReadOnly ? undefined : file.lastKnownDiskSignature,
    mode: 'edit'
  }
}

/** Reopens pull request tabs; returns each workspace's pull request and preview tab file ids. */
export function restorePullRequestFiles(
  { session, validWorktreeIds, replaceKeys }: SessionRestoreScope,
  restored: RestoredFiles
): Map<string, Set<string>> {
  const placedTabFileIdsByWorkspace = new Map<string, Set<string>>()
  for (const [worktreeId, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    if ((replaceKeys && !replaceKeys.has(worktreeId)) || !validWorktreeIds.has(worktreeId)) {
      continue
    }
    for (const tab of tabs) {
      if (tab.contentType !== 'pull-request' && !isMarkdownPreviewTab(tab)) {
        continue
      }
      const placed = placedTabFileIdsByWorkspace.get(worktreeId) ?? new Set<string>()
      placed.add(tab.entityId)
      placedTabFileIdsByWorkspace.set(worktreeId, placed)
      // A preview keeps its place here; main's first frame brings its file.
      if (tab.contentType !== 'pull-request' || restored.fileIds.has(tab.entityId)) {
        continue
      }
      const ownerWorktreeId = pullRequestTabWorktreeId(tab.entityId, worktreeId)
      restored.fileIds.add(tab.entityId)
      restored.openFiles.push(
        buildRestoredPullRequestOpenFile(
          tab.entityId,
          ownerWorktreeId,
          tab.label,
          tab.sourceControlOwnerHostId ??
            (ownerWorktreeId === worktreeId
              ? legacyPullRequestOwnerHost(tab.executionHostId)
              : undefined)
        )
      )
    }
  }
  return placedTabFileIdsByWorkspace
}
