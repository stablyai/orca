// Layout-owner editor opens/closes/promotions/moves/renames reach main before drawing (editor-tab-*-through-layout-owner, restored-editor-move-through-layout-owner).

import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { LayoutEditorFile } from '#shared/workspace-layout/workspace-layout-model'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { isEditorTabContentType } from './editor-tab-content-type'

/** The preview tabs that show a file, which making the file permanent promotes. */
export function previewEditorTabsOf(
  tabsByWorktree: AppState['unifiedTabsByWorktree'],
  fileId: string,
  tabId?: string
): Tab[] {
  return Object.values(tabsByWorktree).flatMap((tabs) =>
    tabs.filter(
      (tab) =>
        tab.entityId === fileId &&
        tab.isPreview === true &&
        isEditorTabContentType(tab.contentType) &&
        (!tabId || tab.id === tabId)
    )
  )
}

/** The fields the window's session save keeps for an edit-mode file. */
export function restorableEditorFile(file: OpenFile): LayoutEditorFile {
  const executionHostId =
    !file.externalSshTargetId?.trim() && !file.runtimeEnvironmentId?.trim()
      ? ownedEditorSshExecutionHostId(
          file.executionHostId ?? file.operationProvenance?.generation.route.executionHostId
        )
      : undefined
  return {
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: file.language,
    ...(file.runtimeEnvironmentId !== undefined
      ? { runtimeEnvironmentId: file.runtimeEnvironmentId }
      : {}),
    ...(file.externalSshTargetId ? { externalSshTargetId: file.externalSshTargetId } : {}),
    ...(executionHostId ? { executionHostId } : {}),
    ...(file.readOnly === true ? { readOnly: true } : {}),
    ...(file.readOnly === true && file.liveTail === true ? { liveTail: true } : {}),
    ...(file.isUntitled === true ? { isUntitled: true } : {}),
    ...(file.isUntitled === true && file.deleteUntouchedOnClose !== undefined
      ? { deleteUntouchedOnClose: file.deleteUntouchedOnClose }
      : {})
  }
}
