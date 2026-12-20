// Main closes orphaned editor tabs in layout-owner builds; single-tab close uses closeContentTabThroughLayoutOwner.

import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  afterPendingTabs,
  hasPendingEntityTab,
  isTabClosePending,
  markPendingCloseCleansFile,
  pendingCloseCleansFile
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { editorContentIsReferenced, openFileIndex } from './workspace-editor-files'
import { isSameEditorOwner } from '../file-ids/editor-file-ids'
import { openWorkspaceEditorItem } from './workspace-editor-item'
import { editorTabContentTypeForMode, isEditorTabContentType } from './editor-tab-content-type'

/** The editor remains writable until the layout owner acknowledges a close. */
export function keepNewEditorEdits(before: AppState, current: AppState, tab: Tab): boolean {
  const id = tab.entityId
  const live = openFileIndex(current.openFiles).get(id)
  const draft = current.editorDrafts[id]
  if (!live || (!live.isDirty && draft === undefined)) {
    return false
  }
  const file = openFileIndex(before.openFiles).get(id)
  if (
    !file ||
    file.filePath !== live.filePath ||
    !isSameEditorOwner(live, file.worktreeId, file.runtimeEnvironmentId) ||
    live.externalSshTargetId !== file.externalSshTargetId
  ) {
    return false
  }
  const newDraft = draft !== undefined && draft !== before.editorDrafts[id]
  const becameDirty = live.isDirty && !file.isDirty && before.editorDrafts[id] === undefined
  if ((!newDraft && !becameDirty) || editorContentIsReferenced(current, id)) {
    return false
  }
  // Reattach the live buffer. A refused fresh open would discard it as orphaned.
  openWorkspaceEditorItem(
    current,
    id,
    tab.worktreeId,
    tab.label,
    editorTabContentTypeForMode(live.mode),
    false,
    tab.groupId,
    'none',
    { retainedFromTabId: tab.id }
  )
  return true
}

/** Drop file content once all tab closes succeed, unless reopened/refused. Repeated closeFile joins pending closes and their existing cleanup; bulk closes may carry none. */
export function closeFileTabsThroughLayoutOwner(
  get: () => AppState,
  tabIds: readonly string[],
  file: { worktreeId: string; fileId: string },
  cleanUp: () => void,
  /** 'cleanup' when the window keeps no reopen record; absent, closeUnifiedTab decides as the window does. */
  recordClose?: 'cleanup'
): void {
  // An earlier closeFile's cleanup waits on these closes: it cleans the file up, once.
  if (tabIds.every(isTabClosePending) && tabIds.some(pendingCloseCleansFile)) {
    return
  }
  const before = get()
  for (const tabId of tabIds) {
    if (!isTabClosePending(tabId)) {
      get().closeUnifiedTab(tabId, {
        editorRetirementHandled: true,
        ...(recordClose ? { recordClose } : {})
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
    if (reopened || outcomes.some((outcome) => outcome === null)) {
      return
    }
    const previous = before.unifiedTabsByWorktree[file.worktreeId]?.find(
      (tab) => tab.entityId === file.fileId
    )
    if (!previous || !keepNewEditorEdits(before, get(), previous)) {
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
