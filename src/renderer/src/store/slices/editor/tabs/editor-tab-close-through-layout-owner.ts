// Main closes orphaned editor tabs in layout-owner builds; single-tab close uses closeContentTabThroughLayoutOwner.

import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  afterPendingTabs,
  hasPendingEntityTab,
  isTabClosePending,
  markPendingCloseCleansFile,
  pendingCloseCleansFile
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { isEditorTabContentType } from './editor-tab-content-type'
import { tabHasUnsavedDraft } from './preserve-late-unsaved-editor-close'

/** Drop file content once all tab closes succeed, unless reopened/refused. Repeated closeFile joins pending closes and their existing cleanup; bulk closes may carry none. */
export function closeFileTabsThroughLayoutOwner(
  get: () => AppState,
  tabIds: readonly string[],
  file: { worktreeId: string; fileId: string },
  cleanUp: () => void,
  /** 'cleanup' when the window keeps no reopen record; absent, closeUnifiedTab decides as the window does. */
  recordClose?: 'cleanup',
  preserveUnsavedDraft?: boolean
): void {
  // An earlier closeFile's cleanup waits on these closes: it cleans the file up, once.
  if (tabIds.every(isTabClosePending) && tabIds.some(pendingCloseCleansFile)) {
    return
  }
  for (const tabId of tabIds) {
    if (!isTabClosePending(tabId)) {
      get().closeUnifiedTab(tabId, {
        editorRetirementHandled: true,
        ...(recordClose ? { recordClose } : {}),
        ...(preserveUnsavedDraft ? { preserveUnsavedDraft: true } : {})
      })
    }
  }
  tabIds.forEach(markPendingCloseCleansFile)
  afterPendingTabs(tabIds, (outcomes) => {
    const reopened =
      hasPendingEntityTab(null, file.fileId) ||
      Object.values(get().unifiedTabsByWorktree)
        .flat()
        .some((tab) => tab.entityId === file.fileId)
    if (
      outcomes.every((outcome) => outcome !== null) &&
      !reopened &&
      !(preserveUnsavedDraft && tabHasUnsavedDraft(get, file.fileId))
    ) {
      cleanUp()
    }
  })
}

/** Editor tabs of a workspace whose file record the window just dropped: main closes them. */
export function closeDroppedEditorFileTabsThroughLayoutOwner(
  state: AppState,
  filesBefore: readonly Pick<OpenFile, 'id' | 'worktreeId'>[],
  worktreeId: string
): void {
  const kept = new Set(state.openFiles.map((file) => file.id))
  const dropped = new Set(
    filesBefore.flatMap((file) =>
      file.worktreeId === worktreeId && !kept.has(file.id) ? [file.id] : []
    )
  )
  const keep = (): void => {}
  for (const tab of state.unifiedTabsByWorktree[worktreeId] ?? []) {
    if (dropped.has(tab.entityId) && isEditorTabContentType(tab.contentType)) {
      sendLayoutApply(
        state,
        worktreeId,
        { type: 'closeTabs', tabIds: [tab.id] },
        { apply: keep, asToday: keep }
      )
    }
  }
}
