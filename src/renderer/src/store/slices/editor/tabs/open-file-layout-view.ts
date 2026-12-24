// Encode/decode nonedit OpenFile views so frames can rebuild diff/conflict/preview/check-detail tabs absent from this window.

import type { EditorTabView } from '../../../../../../shared/editor/views/editor-tab-view-types'
import type { LayoutEditorView } from '../../../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import { pickStoredFields } from '../../../../../../shared/workspace-layout/persistence/stored-record-fields'
import type { OpenFile } from '../types/open-file'

const DIFF_VIEW_FIELDS = [
  'diffSource',
  'branchCompare',
  'commitCompare',
  'branchOldPath',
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
  return {
    view,
    file: {
      // Why only another's: the placement's own id would go stale when the workspace is renamed.
      ...(file.worktreeId !== placementWorkspaceId ? { worktreeId: file.worktreeId } : {}),
      filePath: file.filePath,
      relativePath: file.relativePath,
      language: file.language,
      ...pickStoredFields(file, [
        'runtimeEnvironmentId',
        'externalSshTargetId',
        'readOnly',
        'sourceControlOwnerHostId'
      ])
    }
  }
}

/** The open file a tab showing `editorView` draws; clean, with none of a window's live state. */
export function openFileOfLayoutEditorView(
  editorView: LayoutEditorView,
  tab: { entityId: string; worktreeId: string; isPreview?: boolean }
): OpenFile {
  return {
    id: tab.entityId,
    worktreeId: tab.worktreeId,
    ...editorView.file,
    isDirty: false,
    ...(tab.isPreview ? { isPreview: true } : {}),
    ...editorView.view
  }
}
