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
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { editorTabShowsFile } from '../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  delayedEditorViewIds,
  flushClosingEditorBuffers
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { isEntityOpenPending } from '../intents/layout-owner-pending-tabs'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

/** Another client can close a tab right after typing here: its editor hands its text over first. */
function flushTabsClosedOnServer(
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
      file.runtimeEnvironmentId &&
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
  flushTabsClosedOnServer(store.getState(), keys, cache)
  const missing = keys.filter((key) =>
    Object.values(cache[key]?.editorDrafts ?? {}).some((draft) => draft.workspaceMissing)
  )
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

export function createRemovedWorkspaces() {
  const removed = new Set<string>()
  return {
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
      after: WorkspaceLayoutCache,
      shown: ReadonlySet<string>
    ): void {
      for (const [key, prev] of previous) {
        if (prev !== undefined && !Object.hasOwn(after, key) && shown.has(key)) {
          removed.add(key)
        }
      }
    },
    /** The removed ones still absent that the source owns, as builds of this flush. */
    takeInto(
      cache: WorkspaceLayoutCache,
      owns: (key: string) => boolean,
      workspaceBuilt: string[]
    ): void {
      if (removed.size === 0) {
        return
      }
      for (const key of removed) {
        if (!cache[key] && owns(key)) {
          workspaceBuilt.push(key)
        }
      }
      removed.clear()
    },
    clear: (): void => removed.clear()
  }
}
