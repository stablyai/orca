import { forgetVideoNotes } from '../../document-media/video-tab-notes'
import { changedRecordKeys } from '@/store/keyed-subscriptions/keyed-entity-store'
import {
  editorPlacementIndex,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import { useCustomEditorViewStore } from '@/store/plugins/file-editors/plugin-custom-editors'
import type { AppState } from '@/store/types'
import { forgetDiffViewerTab } from '../../diff/monaco-view/diff-monaco-model-disposal'
import {
  unpinEditorViewStateOwner,
  type EditorViewStateOwner
} from '@/lib/editor/view-state/editor-view-state-cache'

export type ViewStateStore = Pick<AppState, 'openFiles' | 'unifiedTabsByWorktree'>

// A tab ID can equal its backing file ID. File-scoped caches have a separate lifetime.
function tabOwnerKey(tabId: string): string {
  return `\0tab:${tabId}`
}

export function liveViewOwnerKey(
  state: ViewStateStore,
  owner: EditorViewStateOwner
): string | undefined {
  if (typeof owner === 'string') {
    return openFileIndex(state.openFiles).has(owner) ? owner : undefined
  }
  const { fileId, tabId } = owner
  const placements = editorPlacementIndex(state.unifiedTabsByWorktree)
  const tab = placements.tabById.get(tabId)
  if (tab?.entityId === fileId || tab?.contentType === 'conflict-review') {
    return tabOwnerKey(tabId)
  }
  // The legacy editor has no placement and uses its file ID as its view ID.
  return tabId === fileId &&
    !placements.tabIdsByEntityId.has(fileId) &&
    openFileIndex(state.openFiles).has(fileId)
    ? fileId
    : undefined
}

export function releaseClosedFileViews(fileId: string): void {
  forgetVideoNotes(fileId)
  unpinEditorViewStateOwner(fileId)
  // The legacy editor keeps its title under its file ID.
  useCustomEditorViewStore.getState().setTitle(fileId, null)
}

export function releaseClosedTabViews(
  before: ViewStateStore['unifiedTabsByWorktree'],
  { unifiedTabsByWorktree: after, openFiles }: ViewStateStore,
  retainDiffTab: (fileId: string, tabId: string) => void
): void {
  if (before === after) {
    return
  }
  const worktrees = changedRecordKeys(before, after)
  // Compare all changed workspaces together so moving a tab preserves its state.
  const removed = new Map<string, string>()
  for (const id of worktrees) {
    for (const tab of before[id] ?? []) {
      removed.set(tab.id, tab.entityId)
    }
  }
  for (const id of worktrees) {
    for (const tab of after[id] ?? []) {
      if (removed.get(tab.id) === tab.entityId) {
        removed.delete(tab.id)
      }
    }
  }
  for (const [tabId, fileId] of removed) {
    unpinEditorViewStateOwner(tabOwnerKey(tabId))
    useCustomEditorViewStore.getState().setTitle(tabId, null)
    forgetVideoNotes(fileId, tabId)
    // Whole-file closure goes through the kept-buffer and reopen checks.
    if (openFileIndex(openFiles).has(fileId)) {
      retainDiffTab(fileId, tabId)
      forgetDiffViewerTab(fileId, tabId)
    }
  }
}
