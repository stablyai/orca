import type { OpenFile } from '@/store/slices/editor/types/open-file'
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
import { isEditorModelDirty } from '../save/queue/editor-save-disk-precondition'
import { createEditorWatcherReloadCoalescer } from './editor-watcher-reload-coalescer'

type ActiveWatchRecord = {
  token: object
  viewIds: readonly string[]
  committed: number | undefined
  order: number
}

/** Centralizes clean-record watch text admission using one shared coalescer keyed by live recordId. */
export function createEditorExternalWatchTextAdmission(store: AppStoreApi): {
  submit: (detail: EditorPathMutationTarget) => void
  onStoreChange: (previousOpenFiles: readonly OpenFile[]) => void
  dispose: () => void
} {
  const textReloads = createEditorWatcherReloadCoalescer()
  const activeRecords = new Map<string, ActiveWatchRecord>()
  let eventGeneration = 0

  const admit = async (recordId: string, jobToken: object): Promise<void> => {
    let invalidationOrder: number | null = null
    store.setState((s) => {
      if (activeRecords.get(recordId)?.token !== jobToken) {
        return s
      }
      const views = editorBufferViewIds(s, recordId)
      const members = s.openFiles.filter(
        (file) =>
          views.includes(file.id) && (file.mode === 'edit' || file.mode === 'markdown-preview')
      )
      if (members.length === 0 || members.some((file) => isEditorModelDirty(s, file))) {
        return s
      }
      const invalidated = invalidateEditorBufferRecord(s.editorBuffers, recordId)
      if (!invalidated) {
        return s
      }
      invalidationOrder = invalidated.diskOrder
      return { editorBuffers: invalidated.editorBuffers }
    })
    if (invalidationOrder === null) {
      return
    }
    const loads: Promise<void>[] = []
    window.dispatchEvent(
      new CustomEvent<EditorExternalTextReloadDetail>(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, {
        detail: {
          recordId,
          viewIds: editorBufferViewIds(store.getState(), recordId),
          diskOrder: invalidationOrder,
          eventGeneration: ++eventGeneration,
          collectLoad: (promise) => {
            loads.push(promise)
          }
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
      const recordIds = new Set<string>()
      for (const file of getOpenFilesForExternalFileChange(state.openFiles, detail)) {
        if (
          (file.mode !== 'edit' && file.mode !== 'markdown-preview') ||
          isEditorModelDirty(state, file)
        ) {
          continue
        }
        const live = liveEditorBufferRecord(state, file.id)
        if (live) {
          recordIds.add(live.recordId)
        }
      }
      for (const recordId of recordIds) {
        const record = state.editorBuffers[recordId]
        if (!record) {
          continue
        }
        let entry = activeRecords.get(recordId)
        if (!entry) {
          entry = {
            token: {},
            viewIds: editorBufferViewIds(state, recordId),
            committed: record.committedDiskOrder,
            order: record.diskOrder
          }
          activeRecords.set(recordId, entry)
        }
        const jobToken = entry.token
        textReloads.run(recordId, () => admit(recordId, jobToken))
      }
    },
    onStoreChange(previousOpenFiles) {
      if (activeRecords.size === 0) {
        return
      }
      const current = store.getState()
      for (const [recordId, entry] of activeRecords) {
        const next = current.editorBuffers[recordId]
        const nextViews = current.editorBufferViews[recordId]
        const replaced =
          !next ||
          !nextViews?.length ||
          !entry.viewIds.some((id) => nextViews.includes(id)) ||
          (entry.committed !== undefined && next.committedDiskOrder === undefined) ||
          (entry.committed === undefined &&
            next.committedDiskOrder === undefined &&
            next.diskOrder !== entry.order &&
            current.openFiles !== previousOpenFiles &&
            !nextViews.some(
              (id) =>
                previousOpenFiles.find((file) => file.id === id)?.fileContentReloadNonce !==
                current.openFiles.find((file) => file.id === id)?.fileContentReloadNonce
            ))
        if (replaced) {
          activeRecords.delete(recordId)
        } else {
          entry.viewIds = nextViews
          entry.committed = next.committedDiskOrder
          entry.order = next.diskOrder
        }
      }
    },
    dispose() {
      activeRecords.clear()
      textReloads.dispose()
    }
  }
}
