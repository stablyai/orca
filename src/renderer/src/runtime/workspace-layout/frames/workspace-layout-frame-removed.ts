// Shown workspaces main removed: they build from no layout, so what the store shows of them goes.

import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  noteDroppedBeforeListing,
  strandMissingWorkspaceTexts
} from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import {
  flushPurgedWorkspaceEdits,
  noticeRemovedUnsavedFiles
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { isWorkspaceReleasingInThisWindow } from '@/runtime/window-ownership/releasing-workspaces'
import { workspaceIdentityForRenderer } from '@/lib/workspace/ownership/window-ownership-client'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  editorTabShowsFile,
  sameEditorFile
} from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { marksWorkspaceMissing } from '@/store/workspace-layout/frames/frame-editor-draft-patch'
import {
  delayedEditorViewIds,
  flushClosingEditorBuffers
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { buildLocalFolderUpgradeRenameState } from '@/store/slices/worktrees/session/local-folder-upgrade-migration'
import { withRenamedPreviewOwners } from '@/store/slices/editor/file-ids/markdown-preview-owner-rename'
import { isEntityOpenPending } from '../intents/layout-owner-pending-tabs'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'

/** Another client can close a tab right after typing here: its editor hands its text over first. */
function flushTabsClosedElsewhere(
  state: AppState,
  changed: readonly string[],
  cache: WorkspaceLayoutCache
): void {
  const views = delayedEditorViewIds()
  if (views.length === 0) {
    return
  }
  const closed = state.openFiles.filter(
    (file) =>
      changed.includes(file.worktreeId) &&
      views.includes(file.id) &&
      !cache[file.worktreeId]?.tabs.some(({ entityId }) =>
        editorTabShowsFile(entityId, file, file.worktreeId)
      )
  )
  if (closed.length > 0) {
    flushClosingEditorBuffers(
      state,
      closed.map(({ id }) => id)
    )
  }
}

/**
 * Main's scan left these workspaces out and kept their unsaved texts. Its frame can arrive before this
 * window's own listing and would drop the files without a notice, so their texts are taken over first.
 */
export function keepMissingTexts(
  store: { getState: () => AppState; setState: (patch: Partial<AppState>) => void },
  changed: Iterable<string>,
  cache: WorkspaceLayoutCache
): AppState {
  const keys = [...changed]
  flushTabsClosedElsewhere(store.getState(), keys, cache)
  const missing = keys.filter((key) => marksWorkspaceMissing(cache[key]))
  // A text recovered already has a tab there, while the waiting copies still carry the mark.
  const isDropped = ({ id, worktreeId, ...file }: OpenFile): boolean =>
    missing.includes(worktreeId) &&
    !isEntityOpenPending(worktreeId, id) &&
    !cache[worktreeId]?.tabs.some(({ entityId }) => editorTabShowsFile(entityId, file, worktreeId))
  const filesOf = (state: AppState) =>
    new Set(state.openFiles.flatMap((file) => (isDropped(file) ? [file.id] : [])))
  if (missing.length === 0 || filesOf(store.getState()).size === 0) {
    return store.getState()
  }
  flushPurgedWorkspaceEdits(
    store.getState(),
    missing.map((id) => ({ id }))
  )
  const state = store.getState()
  const closed = filesOf(state)
  noteDroppedBeforeListing(missing)
  const editorBufferKeepRequest = noticeRemovedUnsavedFiles(state, closed)
  store.setState({
    ...strandMissingWorkspaceTexts(state, missing, isDropped),
    ...(editorBufferKeepRequest ? { editorBufferKeepRequest } : {})
  })
  return store.getState()
}

function tabEntityIds(state: AppState, keys: readonly string[]): Set<string> {
  return new Set(
    keys.flatMap((key) => (state.unifiedTabsByWorktree[key] ?? []).map((tab) => tab.entityId))
  )
}

/** Another file can hold equal text, so the text alone does not tell. */
function isTextShownAfter(before: AppState, patch: Partial<AppState>, file: OpenFile): boolean {
  const text = before.editorDrafts[file.id]
  return (
    text !== undefined &&
    (patch.openFiles ?? []).some(
      (shown) =>
        patch.editorDrafts?.[shown.id] === text &&
        sameEditorFile(shown, file) &&
        getExecutionHostIdForWorktree(before, shown.worktreeId) ===
          getExecutionHostIdForWorktree(before, file.worktreeId)
    )
  )
}

export function createRemovedWorkspaces(store: { getState: () => AppState }) {
  const removed = new Set<string>()
  const renamed = new Map<string, string>()
  let taken: string[] = []
  return {
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
      after: WorkspaceLayoutCache,
      shown: ReadonlySet<string>
    ): void {
      const gone = [...previous].flatMap(([key, prev]) =>
        prev !== undefined && !Object.hasOwn(after, key) && shown.has(key) ? [key] : []
      )
      if (gone.length > 0) {
        gone.forEach((key) => removed.add(key))
        // Not in the flush: its builds already read the store.
        flushPurgedWorkspaceEdits(
          store.getState(),
          gone.map((id) => ({ id }))
        )
        const added = [...previous.keys()].filter((key) => !previous.get(key) && after[key])
        for (const oldKey of gone) {
          // Not by tab: a tab moved out of a workspace keeps its id, but joins another group.
          const groupIds = new Set(previous.get(oldKey)?.groups.map(({ id }) => id))
          const newKey = added.find((key) => after[key]?.groups.some(({ id }) => groupIds.has(id)))
          if (newKey) {
            renamed.set(oldKey, newKey)
          }
        }
      }
    },
    /** `state` with what the window holds of renamed workspaces moved to their new keys: the frame comes before main's answer does. */
    renamedPatch(state: AppState, cache: WorkspaceLayoutCache): Partial<AppState> {
      let patch: Partial<AppState> = {}
      for (const [oldKey, newKey] of renamed) {
        // A later frame of this flush can undo it.
        if (cache[oldKey] || !cache[newKey]) {
          continue
        }
        const current = { ...state, ...patch }
        const moved = buildLocalFolderUpgradeRenameState(current, oldKey, newKey)
        patch = { ...patch, ...withRenamedPreviewOwners(current, moved, oldKey, newKey) }
      }
      renamed.clear()
      return patch
    },
    /** The removed ones still absent that the source owns, as builds of this flush. */
    takeInto(
      cache: WorkspaceLayoutCache,
      owns: (key: string) => boolean,
      workspaceBuilt: string[]
    ): void {
      taken = [...removed].filter((key) => !cache[key] && owns(key))
      workspaceBuilt.push(...taken)
      removed.clear()
    },
    /** Notices the unsaved texts `patch` closes with them; for the same store write. */
    noticeTexts(before: AppState, patch: Partial<AppState>): Partial<AppState> {
      // Moving to another window looks the same, and that window shows the texts.
      const gone = taken.filter((key) => {
        const hostId = getExecutionHostIdForWorktree(before, key)
        return !isWorkspaceReleasingInThisWindow(workspaceIdentityForRenderer(key, hostId))
      })
      taken = []
      if (gone.length === 0 || !patch.openFiles) {
        return {}
      }
      const closed = tabEntityIds(before, gone)
      patch.openFiles.forEach((file) => closed.delete(file.id))
      // A renamed workspace shows them again under its new key.
      for (const file of before.openFiles) {
        if (closed.has(file.id) && isTextShownAfter(before, patch, file)) {
          closed.delete(file.id)
        }
      }
      const editorBufferKeepRequest = noticeRemovedUnsavedFiles(before, closed)
      return editorBufferKeepRequest ? { editorBufferKeepRequest } : {}
    },
    has: (key: string): boolean => removed.has(key),
    clear: (): void => {
      removed.clear()
      renamed.clear()
    }
  }
}
