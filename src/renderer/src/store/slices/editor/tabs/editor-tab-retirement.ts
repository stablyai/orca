import { closedEditorTabOrder } from '../closing/recently-closed-editor-tabs'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type { EditorSet, EditorGet } from '../types/editor-set-get'
import { createRecentlyClosedTabPositionIndex } from '../../tabs/recently-closed-tab-position'
import { pushRecentlyClosedTabKind } from '../../tabs/recently-closed-tabs'
import { MAX_RECENT_CLOSED_EDITOR_TABS, type OpenFile } from '../types/open-file'
import { shouldDeleteUntouchedUntitledFile } from './untitled-file-cleanup'
import { isEditorTabContentType } from './editor-tab-content-type'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { hasPendingEntityTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { noticeRemovedUnsavedFiles } from '../../worktrees/teardown/removed-workspace-unsaved-files'
import { hasUnsavedEditorDraft } from '../buffers/editor-draft-state'
import { tabHasUnsavedDraft } from './preserve-late-unsaved-editor-close'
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

export type EditorTabRetirementOptions = {
  readonly discardUnsavedDraft?: boolean
  readonly preserveUnsavedDraft?: boolean
}

/** Capture placements before their groups disappear; a bulk close publishes history once. */
export function editorTabsRetirement(
  set: EditorSet,
  get: EditorGet,
  before: AppState,
  tabs: readonly Tab[],
  options?: EditorTabRetirementOptions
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
    const retiringTabIds = new Set(closed.map(({ tab }) => tab.id))
    set((state) => {
      let history = state.recentlyClosedEditorTabsByWorktree
      let kinds = state.recentlyClosedTabKindsByWorktree
      const counts = new Map<string, number>()
      for (const { tab, file, position } of closed) {
        if (
          hasPendingEntityTab(null, file.id, retiringTabIds) ||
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
    // of a file dirty when the close began (Save with only the host's draft) keeps its host tab.
    const currentFiles = openFileIndex(current.openFiles)
    for (const { file, tab } of closed) {
      if (hasPendingEntityTab(null, file.id, retiringTabIds)) {
        continue
      }
      const discarding = options?.discardUnsavedDraft === true
      const currentFile = currentFiles.get(file.id)
      const liveDirty = Boolean(currentFile?.isDirty) || hasUnsavedEditorDraft(current, file.id)
      if (
        discarding ||
        (!file.isDirty && !liveDirty) ||
        placements.workspacesByEntityId.get(tab.entityId)?.has(tab.worktreeId)
      ) {
        notifyHostOfMirroredEditorClose(before, tab.worktreeId, file.id, tab.id, {
          force: discarding
        })
      }
    }
    const released = new Map(closed.map(({ file, tab }) => [file.id, tab.worktreeId]))
    for (const [id, workspaceId] of released) {
      releaseUnreferencedEditorContent(get, id, workspaceId, {
        preserveUnsavedDraft: options?.preserveUnsavedDraft,
        exceptTabIds: retiringTabIds
      })
    }
  }
}

export function editorTabRetirement(
  set: EditorSet,
  get: EditorGet,
  before: AppState,
  tab: Tab,
  options?: EditorTabRetirementOptions
) {
  return editorTabsRetirement(set, get, before, [tab], options)
}

export function releaseUnreferencedEditorContent(
  get: EditorGet,
  entityId: string,
  placementWorkspaceId?: string,
  options?: Pick<EditorTabRetirementOptions, 'preserveUnsavedDraft'> & {
    readonly exceptTabIds?: ReadonlySet<string>
  }
): void {
  if (hasPendingEntityTab(null, entityId, options?.exceptTabIds)) {
    return
  }
  const state = get()
  if (
    openFileIndex(state.openFiles).has(entityId) &&
    !editorContentIsReferenced(state, entityId, options?.exceptTabIds)
  ) {
    const exceptOpts = options?.exceptTabIds ? { exceptTabIds: options.exceptTabIds } : {}
    if (options?.preserveUnsavedDraft && tabHasUnsavedDraft(get, entityId)) {
      const latest = get()
      const keepEditorBuffer = noticeRemovedUnsavedFiles(latest, new Set([entityId]))
      if (!keepEditorBuffer) {
        return
      }
      latest.closeFile(entityId, {
        captureRecentlyClosed: false,
        placementWorkspaceId,
        keepEditorBuffer,
        ...exceptOpts
      })
      return
    }
    state.closeFile(entityId, {
      captureRecentlyClosed: false,
      placementWorkspaceId,
      ...exceptOpts
    })
  }
}
