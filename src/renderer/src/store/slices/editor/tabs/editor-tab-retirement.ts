import type { EditorCloseConsent } from '#shared/workspace-layout/client-views/editor-close-consent'
import { closedEditorTabOrder } from '../closing/recently-closed-editor-tabs'
import { keepEditsTypedWhileClosing } from '../closing/keep-edits-typed-while-closing'
import type { EditorBufferKeepRequest } from '../buffers/editor-buffer-kept'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import {
  createRecentlyClosedTabPositionIndex,
  type RecentlyClosedTabPosition
} from '../../tabs/recently-closed-tab-position'
import { prependClosedTabEntries } from '../../tabs/recently-closed-tabs'
import { MAX_RECENT_CLOSED_EDITOR_TABS, type OpenFile } from '../types/open-file'
import { shouldDeleteUntouchedUntitledFile } from './untitled-file-cleanup'
import { isEditorTabContentType } from './editor-tab-content-type'
import {
  canCloseMirroredEditorWithConsent,
  notifyHostOfMirroredEditorClose
} from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import {
  editorContentIsReferenced,
  editorPlacementIndex,
  openFileIndex
} from './workspace-editor-files'

export function shouldRememberEditorTab(file: OpenFile, drafts: AppState['editorDrafts']): boolean {
  return (
    file.mode !== 'markdown-preview' && !shouldDeleteUntouchedUntitledFile(file, file.id in drafts)
  )
}

/** Capture placements before their groups disappear; a bulk close publishes history once. */
export function editorTabsRetirement(
  set: AppStoreSet,
  get: AppStoreGet,
  before: AppState,
  tabs: readonly Tab[],
  options?: EditorCloseConsent
) {
  const files = openFileIndex(before.openFiles)
  const positions = new Map<string, ReturnType<typeof createRecentlyClosedTabPositionIndex>>()
  const views = tabs.flatMap((tab) => {
    const file = isEditorTabContentType(tab.contentType) ? files.get(tab.entityId) : undefined
    if (!file) {
      return []
    }
    let index = positions.get(tab.worktreeId)
    if (!index) {
      index = createRecentlyClosedTabPositionIndex(before, tab.worktreeId)
      positions.set(tab.worktreeId, index)
    }
    return [{ tab, file, position: index.positionFor(file.id, tab.id) }]
  })
  return () => {
    const current = get()
    const placements = editorPlacementIndex(current.unifiedTabsByWorktree)
    const closed = views.filter(({ tab }) => !placements.workspaceByTabId.has(tab.id))
    if (closed.length === 0) {
      return
    }
    const keepEditorBuffer = options?.discardUnsavedDraft
      ? undefined
      : keepEditsTypedWhileClosing(
          get,
          before,
          closed.map(({ file }) => file.id)
        )
    set((state) => {
      let history = state.recentlyClosedEditorTabsByWorktree
      let kinds = state.recentlyClosedTabKindsByWorktree
      const counts = new Map<string, number>()
      // Push right to left so the leftmost tab is newest: pre-close positions only rebuild the order
      // when reopen restores left to right, as close-all does.
      const rightToLeft = closed.toSorted(
        (a, b) => positionKey(b.position) - positionKey(a.position)
      )
      for (const { tab, file, position } of rightToLeft) {
        if (
          !keepEditorBuffer?.viewIds.has(file.id) &&
          !shouldRememberEditorTab(file, before.editorDrafts)
        ) {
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
      if (counts.size) {
        kinds = { ...kinds }
        for (const [workspaceId, count] of counts) {
          kinds[workspaceId] = prependClosedTabEntries(kinds[workspaceId], 'editor', count)
        }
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
    // of a file dirty when the close began (Save with only the host's draft) keeps its host tab.
    for (const { file, tab } of closed) {
      const discarding = options?.discardUnsavedDraft === true
      if (
        discarding ||
        !file.isDirty ||
        placements.workspacesByEntityId.get(tab.entityId)?.has(tab.worktreeId)
      ) {
        notifyHostOfMirroredEditorClose(before, tab.worktreeId, file.id, tab.id, options)
      }
    }
    const released = new Map(closed.map(({ file, tab }) => [file.id, tab.worktreeId]))
    for (const [id, workspaceId] of released) {
      releaseUnreferencedEditorContent(get, id, workspaceId, keepEditorBuffer)
    }
  }
}

function positionKey(position: RecentlyClosedTabPosition | undefined): number {
  return position?.groupIndex ?? position?.tabBarIndex ?? -1
}

export function editorTabRetirement(
  set: AppStoreSet,
  get: AppStoreGet,
  before: AppState,
  tab: Tab,
  options?: EditorCloseConsent
) {
  if (
    (options?.pinConfirmed || options?.discardUnsavedDraft) &&
    isEditorTabContentType(tab.contentType) &&
    !canCloseMirroredEditorWithConsent(before, tab.entityId, tab.id, tab.worktreeId)
  ) {
    return null
  }
  return editorTabsRetirement(set, get, before, [tab], options)
}

export function releaseUnreferencedEditorContent(
  get: AppStoreGet,
  entityId: string,
  placementWorkspaceId?: string,
  keepEditorBuffer?: EditorBufferKeepRequest
): void {
  const state = get()
  if (openFileIndex(state.openFiles).has(entityId) && !editorContentIsReferenced(state, entityId)) {
    state.closeFile(entityId, {
      captureRecentlyClosed: false,
      placementWorkspaceId,
      keepEditorBuffer
    })
  }
}
