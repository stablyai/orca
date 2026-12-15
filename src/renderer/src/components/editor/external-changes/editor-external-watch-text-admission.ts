import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  invalidateEditorBufferRecord,
  liveEditorBufferRecord
} from '@/store/slices/editor/buffers/editor-buffer-record'
import { editorBufferViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  getOpenFilesForExternalFileChange,
  ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT,
  type EditorExternalTextReloadDetail,
  type EditorPathMutationTarget
} from '../autosave/editor-autosave'
import type { AppStoreApi } from '../save/queue/editor-save-queue-contract'
import { markFileChangedOnDisk } from './editor-changed-on-disk-mark'
import { hasRecentSelfWrite } from './editor-self-write-registry'
import { createEditorWatcherReloadCoalescer } from './editor-watcher-reload-coalescer'

/** Centralizes clean-record watch text admission using one shared coalescer keyed by live record lifetime. */
export function createEditorExternalWatchTextAdmission(store: AppStoreApi): {
  submit: (detail: EditorPathMutationTarget) => void
  dispose: () => void
} {
  const textReloads = createEditorWatcherReloadCoalescer()
  let eventGeneration = 0

  const admit = async (recordId: string, seedOrder: number): Promise<void> => {
    const current = store.getState()
    const live = current.editorBuffers[recordId]
    if (!live || live.seedOrder !== seedOrder) {
      return
    }
    const byId = openFileIndex(current.openFiles)
    const members = editorBufferViewIds(current, recordId)
      .map((id) => byId.get(id))
      .filter(
        (f): f is NonNullable<typeof f> =>
          f !== undefined && (f.mode === 'edit' || f.mode === 'markdown-preview')
      )
    if (members.length === 0) {
      return
    }
    if (live.isDirty) {
      const dirty = members.find((f) => f.isDirty && f.mode === 'edit') ?? members[0]
      if (!hasRecentSelfWrite(dirty.filePath, dirty.runtimeEnvironmentId)) {
        markFileChangedOnDisk(current, dirty, {
          connectionId: getConnectionIdForFile(dirty.worktreeId, dirty.filePath) ?? undefined,
          origin: 'live'
        })
      }
      return
    }
    let diskOrder: number | null = null
    store.setState((s) => {
      const record = s.editorBuffers[recordId]
      const next =
        record?.seedOrder === seedOrder && !record.isDirty
          ? invalidateEditorBufferRecord(s.editorBuffers, recordId)
          : null
      if (!next) {
        return s
      }
      diskOrder = next.diskOrder
      return { editorBuffers: next.editorBuffers }
    })
    if (diskOrder === null) {
      return
    }
    const loads: Promise<void>[] = []
    window.dispatchEvent(
      new CustomEvent<EditorExternalTextReloadDetail>(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, {
        detail: {
          recordId,
          viewIds: editorBufferViewIds(store.getState(), recordId),
          diskOrder,
          eventGeneration: ++eventGeneration,
          collectLoad: (promise) => loads.push(promise)
        }
      })
    )
    if (loads.length > 0) {
      await Promise.allSettled(loads)
    }
  }

  return {
    submit(detail) {
      const state = store.getState()
      const seen = new Set<string>()
      for (const file of getOpenFilesForExternalFileChange(state.openFiles, detail)) {
        if (file.mode !== 'edit' && file.mode !== 'markdown-preview') {
          continue
        }
        const live = liveEditorBufferRecord(state, file.id)
        if (!live || live.record.isDirty || seen.has(live.recordId)) {
          continue
        }
        seen.add(live.recordId)
        const { recordId, record } = live
        textReloads.run(`${recordId}::${record.seedOrder}`, () => admit(recordId, record.seedOrder))
      }
    },
    dispose: () => textReloads.dispose()
  }
}
