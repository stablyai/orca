import { closedEditorTabOrder } from '../closing/recently-closed-editor-tabs'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type { EditorSet, EditorGet } from '../types/editor-set-get'
import { createRecentlyClosedTabPositionIndex } from '../../tabs/recently-closed-tab-position'
import { pushRecentlyClosedTabKind } from '../../tabs/recently-closed-tabs'
import { MAX_RECENT_CLOSED_EDITOR_TABS } from '../types/open-file'
import { isEditorTabContentType } from './editor-tab-content-type'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import {
  editorContentIsReferenced,
  editorPlacementIndex,
  openFileIndex
} from './workspace-editor-files'

/** Capture placements before their groups disappear; a bulk close can retire consecutive editor placements together. */
export function editorTabsRetirement(
  set: EditorSet,
  get: EditorGet,
  before: AppState,
  tabs: readonly Tab[]
) {
  const files = openFileIndex(before.openFiles)
  const positions = new Map<string, ReturnType<typeof createRecentlyClosedTabPositionIndex>>()
  const viewFor = (tab: Tab) => {
    const file = isEditorTabContentType(tab.contentType) ? files.get(tab.entityId) : undefined
    if (!file) {
      return undefined
    }
    let index = positions.get(tab.worktreeId)
    if (!index) {
      index = createRecentlyClosedTabPositionIndex(before, tab.worktreeId)
      positions.set(tab.worktreeId, index)
    }
    return { tab, file, position: index.positionFor(file.id, tab.id) }
  }
  const views = new Map(tabs.map((tab) => [tab.id, viewFor(tab)]))
  return (closedTabs: readonly Tab[] = tabs) => {
    if (!closedTabs.length) {
      return
    }
    const current = get()
    const placements = editorPlacementIndex(current.unifiedTabsByWorktree)
    const closed = closedTabs.flatMap((tab) => {
      const view = views.get(tab.id)
      return view && !placements.workspaceByTabId.has(tab.id) ? [view] : []
    })
    if (closed.length === 0) {
      return
    }
    set((state) => {
      let history = state.recentlyClosedEditorTabsByWorktree
      let kinds = state.recentlyClosedTabKindsByWorktree
      const counts = new Map<string, number>()
      for (const { tab, file, position } of closed) {
        if (file.mode === 'markdown-preview') {
          continue
        }
        const { id, isDirty: _dirty, mirroredFromRuntimeSession: _mirrored, ...snapshot } = file
        if (history === state.recentlyClosedEditorTabsByWorktree) {
          history = { ...history }
        }
        history[tab.worktreeId] = [
          { ...snapshot, reopenId: id, ...(position ? { position } : {}) },
          ...(history[tab.worktreeId] ?? [])
        ].slice(0, MAX_RECENT_CLOSED_EDITOR_TABS)
        counts.set(tab.worktreeId, (counts.get(tab.worktreeId) ?? 0) + 1)
      }
      for (const [workspaceId, count] of counts) {
        kinds = pushRecentlyClosedTabKind(kinds, workspaceId, 'editor', count)
      }
      const closedIdsByWorkspace = new Map<string, Set<string>>()
      for (const { tab } of closed) {
        const ids = closedIdsByWorkspace.get(tab.worktreeId) ?? new Set<string>()
        ids.add(tab.id)
        if (!placements.workspacesByEntityId.get(tab.entityId)?.has(tab.worktreeId)) {
          ids.add(tab.entityId)
        }
        closedIdsByWorkspace.set(tab.worktreeId, ids)
      }
      return {
        recentlyClosedEditorTabsByWorktree: history,
        recentlyClosedTabKindsByWorktree: kinds,
        ...closedEditorTabOrder(state, closedIdsByWorkspace)
      }
    })
    // The tabs already left the strip, so closeFile can no longer name the host's tabs. The last view
    // of a file dirty when the close began (Save with only the host's draft) keeps its host tab; a file
    // edited while an earlier segment waited settles before this segment retires, so read its dirtiness
    // now rather than from the capture taken before any close ran.
    const openNow = openFileIndex(get().openFiles)
    for (const { file, tab } of closed) {
      const isDirty = openNow.get(file.id)?.isDirty ?? file.isDirty
      if (!isDirty || placements.workspacesByEntityId.get(tab.entityId)?.has(tab.worktreeId)) {
        notifyHostOfMirroredEditorClose(before, tab.worktreeId, file.id, tab.id)
      }
    }
    const released = new Map(closed.map(({ file, tab }) => [file.id, tab.worktreeId]))
    for (const [id, workspaceId] of released) {
      releaseUnreferencedEditorContent(get, id, workspaceId)
    }
  }
}

export function editorTabRetirement(set: EditorSet, get: EditorGet, before: AppState, tab: Tab) {
  return editorTabsRetirement(set, get, before, [tab])
}

export function releaseUnreferencedEditorContent(
  get: EditorGet,
  entityId: string,
  placementWorkspaceId?: string
): void {
  const state = get()
  if (openFileIndex(state.openFiles).has(entityId) && !editorContentIsReferenced(state, entityId)) {
    state.closeFile(entityId, { captureRecentlyClosed: false, placementWorkspaceId })
  }
}
