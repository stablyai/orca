import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { flushRemovalPendingEdits } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import {
  afterPendingTab,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '../../../types'
import { noticeRemovedUnsavedFiles } from '../../worktrees/teardown/removed-workspace-unsaved-files'
import { hasUnsavedEditorDraft } from '../buffers/editor-draft-state'
import { isEditorTabContentType } from './editor-tab-content-type'
import { openEditorTabThroughLayoutOwner } from './editor-tab-open-through-layout-owner'
import { editorContentIsReferenced, openFileIndex } from './workspace-editor-files'

export function tabHasUnsavedDraft(get: () => AppState, entityId: string): boolean {
  flushRemovalPendingEdits(get(), [entityId])
  return hasUnsavedEditorDraft(get(), entityId)
}

function retainDroppedDraftIfUnreferenced(
  get: () => AppState,
  entityId: string,
  worktreeId: string
): void {
  const latest = get()
  if (
    !openFileIndex(latest.openFiles).has(entityId) ||
    editorContentIsReferenced(latest, entityId) ||
    hasPendingEntityTab(null, entityId)
  ) {
    return
  }
  flushRemovalPendingEdits(latest, [entityId])
  const flushed = get()
  const keepEditorBuffer = noticeRemovedUnsavedFiles(flushed, new Set([entityId]))
  if (keepEditorBuffer) {
    flushed.closeFile(entityId, {
      captureRecentlyClosed: false,
      placementWorkspaceId: worktreeId,
      keepEditorBuffer
    })
  }
}

export function preserveLateUnsavedEditorClose(
  get: () => AppState,
  tab: Pick<Tab, 'entityId' | 'worktreeId' | 'groupId' | 'contentType'> & { label?: string }
): void {
  const { contentType } = tab
  if (!isEditorTabContentType(contentType)) {
    return
  }
  const state = get()
  const labelInit = tab.label !== undefined ? { label: tab.label } : {}
  const newTabId = openEditorTabThroughLayoutOwner(state, {
    fileId: tab.entityId,
    worktreeId: tab.worktreeId,
    contentType,
    isPreview: false,
    groupId: tab.groupId,
    selection: 'active',
    drawHere: (drawnTabId) =>
      state.createUnifiedTab?.(tab.worktreeId, contentType, {
        id: drawnTabId,
        entityId: tab.entityId,
        ...labelInit,
        targetGroupId: tab.groupId,
        isPreview: false,
        activate: true,
        recordInteraction: false
      })
  })
  if (newTabId) {
    afterPendingTab(newTabId, (outcome) => {
      if (outcome === null) {
        retainDroppedDraftIfUnreferenced(get, tab.entityId, tab.worktreeId)
      }
    })
    return
  }
  const restored = state.createUnifiedTab?.(tab.worktreeId, contentType, {
    entityId: tab.entityId,
    ...labelInit,
    targetGroupId: tab.groupId,
    isPreview: false,
    activate: true,
    recordInteraction: false
  })
  if (!restored || !editorContentIsReferenced(get(), tab.entityId)) {
    retainDroppedDraftIfUnreferenced(get, tab.entityId, tab.worktreeId)
  }
}
