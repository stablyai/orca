// Encode/decode nonedit OpenFile views so frames can rebuild diff/conflict/preview/check-detail tabs absent from this window.

import type { EditorTabView } from '#shared/editor/views/editor-tab-view-types'
import type { LayoutEditorView } from '#shared/workspace-layout/editor-tabs/layout-editor-view'
import { parseMarkdownPreviewFileId } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { pickStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { buildOwnedEditorFileId } from '../file-ids/editor-file-ids'
import type { OpenFile } from '../types/open-file'

const DIFF_VIEW_FIELDS = [
  'diffSource',
  'branchCompare',
  'commitCompare',
  'pullRequestDiff',
  'branchOldPath',
  'stagedInSubmodule',
  'combinedAlternate',
  'combinedAreaFilter',
  'branchEntriesSnapshot',
  'commitEntriesSnapshot',
  'uncommittedEntriesSnapshot',
  'skippedConflicts'
] as const satisfies readonly (keyof OpenFile)[]

function editorTabViewOf(file: OpenFile): EditorTabView | null {
  switch (file.mode) {
    case 'edit':
      return { mode: 'edit', ...(file.conflict ? { conflict: file.conflict } : {}) }
    case 'diff':
      return { mode: 'diff', ...pickStoredFields(file, DIFF_VIEW_FIELDS) }
    case 'markdown-preview':
      return {
        mode: 'markdown-preview',
        ...pickStoredFields(file, ['markdownPreviewSourceFileId', 'markdownPreviewAnchor'])
      }
    case 'conflict-review':
      return { mode: 'conflict-review', ...pickStoredFields(file, ['conflictReview']) }
    case 'git-graph':
      return { mode: 'git-graph' }
    case 'pull-request':
      return { mode: 'pull-request' }
    case 'check-details':
      return { mode: 'check-details', ...pickStoredFields(file, ['checkRunDetails']) }
  }
}

/** Null for a plain edit-mode file: its saved file record already rebuilds it. */
export function layoutEditorViewOfOpenFile(
  file: OpenFile,
  placementWorkspaceId = file.worktreeId
): LayoutEditorView | null {
  if (file.mode === 'edit' && !file.conflict && placementWorkspaceId === file.worktreeId) {
    return null
  }
  const view = editorTabViewOf(file)
  if (!view) {
    return null
  }
  const executionHostId =
    !file.externalSshTargetId?.trim() && !file.runtimeEnvironmentId?.trim()
      ? ownedEditorSshExecutionHostId(
          file.executionHostId ?? file.operationProvenance?.generation.route.executionHostId
        )
      : undefined
  return {
    view,
    file: {
      worktreeId: file.worktreeId,
      filePath: file.filePath,
      relativePath: file.relativePath,
      language: file.language,
      ...pickStoredFields(file, [
        'runtimeEnvironmentId',
        'externalSshTargetId',
        'readOnly',
        'sourceControlOwnerHostId'
      ]),
      ...(executionHostId ? { executionHostId } : {})
    }
  }
}

/** The open file a tab showing `editorView` draws; clean, with none of a window's live state. */
export function openFileOfLayoutEditorView(
  editorView: LayoutEditorView,
  tab: { entityId: string; worktreeId: string; isPreview?: boolean }
): OpenFile {
  const file: OpenFile = {
    id: tab.entityId,
    worktreeId: tab.worktreeId,
    ...editorView.file,
    isDirty: false,
    ...(tab.isPreview ? { isPreview: true } : {}),
    ...editorView.view
  }
  // Why: its saved source id can be a bare path, which another workspace's or host's file may hold here.
  return file.mode === 'markdown-preview'
    ? {
        ...file,
        markdownPreviewSourceFileId: buildOwnedEditorFileId(
          file.filePath,
          file.worktreeId,
          file.runtimeEnvironmentId,
          parseMarkdownPreviewFileId(tab.entityId)?.executionHostId
        )
      }
    : file
}
