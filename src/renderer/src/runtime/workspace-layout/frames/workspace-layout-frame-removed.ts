// Shown workspaces main removed: they build from no layout, so what the store shows of them goes.

import type { AppState } from '@/store/types'
import { strandMissingWorkspaceTexts } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import { omitRecordKeys } from '@/store/slices/worktrees/teardown/record-key-omission'
import {
  flushPurgedWorkspaceEdits,
  noticeRemovedUnsavedFiles
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

/**
 * Main's scan left these workspaces out and kept their unsaved texts. Its frame can arrive before this
 * window's own listing and would drop the files without a notice, so their texts are taken over first.
 */
export function closeMissingFiles(
  store: { getState: () => AppState; setState: (patch: Partial<AppState>) => void },
  changed: Iterable<string>,
  cache: WorkspaceLayoutCache
): AppState {
  const missing = [...changed].filter((key) =>
    Object.values(cache[key]?.editorDrafts ?? {}).some((draft) => draft.workspaceMissing)
  )
  const filesOf = (state: AppState) =>
    new Set(state.openFiles.flatMap((f) => (missing.includes(f.worktreeId) ? [f.id] : [])))
  if (missing.length === 0 || filesOf(store.getState()).size === 0) {
    return store.getState()
  }
  flushPurgedWorkspaceEdits(
    store.getState(),
    missing.map((id) => ({ id }))
  )
  const state = store.getState()
  const closed = filesOf(state)
  const editorBufferKeepRequest = noticeRemovedUnsavedFiles(state, closed)
  store.setState({
    ...strandMissingWorkspaceTexts(state, missing),
    openFiles: state.openFiles.filter((file) => !closed.has(file.id)),
    editorDrafts: omitRecordKeys(state.editorDrafts, closed),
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
