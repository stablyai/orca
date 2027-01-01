import type { ActiveWorktreeStateTransition } from '../../worktrees/session/worktree-selection-contract'
import type { AppState } from '../../../types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { rekeyFileIdRecord } from '../file-ids/open-file-path-rekey'
import { rekeyEditorBuffers, writeEditorBuffer } from '../buffers/editor-buffer-record'
import type {
  RestoredEditorOwnerMigration,
  RestoredEditorOwnerResult
} from '../types/restored-editor-owner'
import { resolveRestoredEditorOwnerDestination } from './restored-editor-owner-destination'
import { rekeyRestoredEditorTabsInPlace } from './restored-editor-owner-in-place'
import { moveRestoredEditorTabsToWorkspace } from './restored-editor-owner-across-workspaces'

/** The group a moved restored tab joins: the workspace's active one, else its first, else a new one. */
export function restoredEditorTargetGroupId(
  s: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  return (
    s.activeGroupIdByWorktree[worktreeId] ??
    s.groupsByWorktree[worktreeId]?.[0]?.id ??
    createBrowserUuid()
  )
}

export function buildRestoredEditorOwnerTransition(
  args: RestoredEditorOwnerMigration,
  assignResult: (result: RestoredEditorOwnerResult) => void,
  /** The group main was asked to append to. */
  proposedTargetGroupId?: string
): ActiveWorktreeStateTransition {
  return (s) => {
    const destination = resolveRestoredEditorOwnerDestination(s, args)
    if (!destination.ok) {
      assignResult({ ok: false, reason: destination.reason })
      return destination.reason === 'stale'
        ? { patch: {}, activate: false }
        : { patch: destination.patch, activate: false }
    }
    const { source, newFileId, previewIdMigrations, operationProvenance } = destination
    // The pause covered every view of the shared record; views staying behind must save again too.
    const settled = writeEditorBuffer(s, source.id, { pendingOwnerMigration: undefined })
    const baseOpenFiles = settled ? settled.openFiles : s.openFiles
    const parsedHost = parseExecutionHostId(args.targetExecutionHostId)
    const externalSshTargetId =
      parsedHost?.kind === 'ssh' && args.targetRuntimeEnvironmentId === null
        ? parsedHost.targetId
        : undefined
    const migrations = new Map([[source.id, newFileId], ...previewIdMigrations])
    const sourceWorktreeId = source.worktreeId
    const targetWorktreeId = args.targetWorktreeId
    const movedTabs = (s.unifiedTabsByWorktree[sourceWorktreeId] ?? []).filter((tab) =>
      migrations.has(tab.entityId)
    )
    const tabIdMigrations = new Map(
      movedTabs.map((tab) => [tab.id, migrations.get(tab.id) ?? tab.id])
    )
    const tabState =
      sourceWorktreeId === targetWorktreeId
        ? rekeyRestoredEditorTabsInPlace(
            s,
            targetWorktreeId,
            migrations,
            tabIdMigrations,
            args.targetExecutionHostId
          )
        : moveRestoredEditorTabsToWorkspace(s, {
            sourceWorktreeId,
            targetWorktreeId,
            targetGroupId:
              proposedTargetGroupId ?? restoredEditorTargetGroupId(s, targetWorktreeId),
            shownFileId: newFileId,
            movedTabs,
            fileIdMigrations: migrations,
            tabIdMigrations,
            executionHostId: args.targetExecutionHostId
          })

    assignResult({ ok: true, fileId: newFileId })
    const lastMovedTabId = movedTabs.at(-1)?.id
    return {
      patch: {
        openFiles: baseOpenFiles.map((file) =>
          file.id === source.id
            ? {
                ...file,
                id: newFileId,
                worktreeId: targetWorktreeId,
                relativePath: args.targetRelativePath,
                runtimeEnvironmentId: args.targetRuntimeEnvironmentId,
                externalSshTargetId,
                operationProvenance,
                pendingOwnerMigration: undefined,
                mirroredFromRuntimeSession: undefined
              }
            : file.markdownPreviewSourceFileId === source.id
              ? {
                  ...file,
                  id: previewIdMigrations.get(file.id) ?? file.id,
                  worktreeId: targetWorktreeId,
                  relativePath: args.targetRelativePath,
                  runtimeEnvironmentId: args.targetRuntimeEnvironmentId,
                  externalSshTargetId,
                  operationProvenance,
                  markdownPreviewSourceFileId: newFileId,
                  pendingOwnerMigration: undefined,
                  mirroredFromRuntimeSession: undefined
                }
              : file
        ),
        ...(settled
          ? rekeyEditorBuffers({ ...s, ...settled }, settled.openFiles, migrations, 'carry')
          : rekeyEditorBuffers(s, s.openFiles, migrations, 'carry', () => ({
              pendingOwnerMigration: undefined
            }))),
        editorDrafts: rekeyFileIdRecord(s.editorDrafts, migrations),
        editorCursorLine: rekeyFileIdRecord(s.editorCursorLine, migrations),
        markdownViewMode: rekeyFileIdRecord(s.markdownViewMode, migrations),
        markdownRichModeSizeOverride: rekeyFileIdRecord(s.markdownRichModeSizeOverride, migrations),
        editorViewMode: rekeyFileIdRecord(s.editorViewMode, migrations),
        markdownFrontmatterVisible: rekeyFileIdRecord(s.markdownFrontmatterVisible, migrations),
        markdownTableOfContentsVisible: rekeyFileIdRecord(
          s.markdownTableOfContentsVisible,
          migrations
        ),
        activeFileId: s.activeFileId ? (migrations.get(s.activeFileId) ?? s.activeFileId) : null,
        ...tabState,
        ...(s.pendingEditorReveal?.fileId && migrations.has(s.pendingEditorReveal.fileId)
          ? {
              pendingEditorReveal: {
                ...s.pendingEditorReveal,
                fileId: migrations.get(s.pendingEditorReveal.fileId)!,
                filePath: source.filePath
              }
            }
          : {}),
        ...(s.pendingEditorFocusRequest?.fileId &&
        migrations.has(s.pendingEditorFocusRequest.fileId)
          ? {
              pendingEditorFocusRequest: {
                ...s.pendingEditorFocusRequest,
                fileId: migrations.get(s.pendingEditorFocusRequest.fileId)!,
                worktreeId: targetWorktreeId
              }
            }
          : {}),
        ...(s.pendingExplorerReveal?.filePath === source.filePath &&
        s.pendingExplorerReveal.worktreeId === sourceWorktreeId
          ? {
              pendingExplorerReveal: {
                ...s.pendingExplorerReveal,
                worktreeId: targetWorktreeId
              }
            }
          : {})
      },
      activate: true,
      preferredActiveUnifiedTabId: lastMovedTabId && tabIdMigrations.get(lastMovedTabId)
    }
  }
}
