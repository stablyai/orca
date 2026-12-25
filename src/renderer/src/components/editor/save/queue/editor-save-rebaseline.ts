import { editorSaveResourceKey } from '@/store/slices/editor/buffers/editor-buffer-identity'
import { sameEditorSaveResource } from './editor-save-writer-view'
import type { AppStoreApi } from './editor-save-queue-contract'
import { writeEditorBuffer } from '@/store/slices/editor/buffers/editor-buffer-record'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getWrittenContentDiskSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import type { FileWriteDiskConflict } from '../../../../../../shared/file-write/file-write-disk-precondition'
import { notifyEditorFileCacheStale } from '../../autosave/editor-autosave'
import { hasPendingEditorBufferChange } from '@/store/slices/editor/buffers/editor-pending-flush'
import { trackExternalChangeConflictAction } from '../../external-changes/editor-external-change-telemetry'
import {
  pauseAutosaveForNonUtf8File,
  resumeAutosaveForNonUtf8File
} from '../../autosave/editor-non-utf8-autosave-pause'
import {
  editorModelSiblingTabs,
  noteEditorBaselineWrite,
  waitForEditorBaselineRestamp
} from './editor-save-disk-precondition'
import { noteEditorConflictReport } from '../../external-changes/editor-conflict-report-count'

export function setModelExternalMutation(
  state: AppState,
  fileId: string,
  mutation: NonNullable<OpenFile['externalMutation']> | null,
  conflictingDiskSignature?: string
): void {
  if (mutation !== null) {
    noteEditorConflictReport(state.openFiles.find((tab) => tab.id === fileId)?.filePath)
  }
  state.setExternalMutation(fileId, mutation, conflictingDiskSignature)
}

/** The banner, deleted tombstone or non-UTF-8 notice explains a refused save and pauses autosave. */
export function markEditorSaveRefusal(
  state: AppState,
  file: OpenFile,
  diskConflict: FileWriteDiskConflict
): void {
  if (diskConflict === 'not-utf8') {
    pauseAutosaveForNonUtf8File(file, state)
    return
  }
  setModelExternalMutation(
    state,
    file.id,
    diskConflict === 'missing' ? 'deleted' : 'changed',
    file.observedDiskChange?.signature
  )
}

/** A Keep in any tab of this text restamps the baseline the save uses, so wait for all of them. */
export function waitForModelBaselineRestamps(state: AppState, file: OpenFile): Promise<unknown> {
  const tab = state.openFiles.find((openFile) => openFile.id === file.id)
  const tabs = tab ? editorModelSiblingTabs(state, tab) : [file]
  return Promise.all(tabs.map((sibling) => waitForEditorBaselineRestamp(sibling.id)))
}

/** Publish baseline, dirty state and drafts together; a completed write never changes another host's record. */
export function settleEditorRecordAfterWrite(
  store: AppStoreApi,
  viewIds: readonly string[],
  source: OpenFile,
  content: string,
  discarded: boolean,
  changeAtSend: OpenFile['observedDiskChange']
): string[] | 'blocked-stale' {
  const resourceKey = editorSaveResourceKey(source, store.getState())
  const signature = getWrittenContentDiskSignature(content)
  // A delayed reply cannot retire a newer warning or the draft it protects.
  const preserve = (change: OpenFile['observedDiskChange']): boolean =>
    discarded || (change !== undefined && change !== changeAtSend && change.signature !== signature)
  const afterWrite = (record: Pick<OpenFile, 'externalMutation' | 'observedDiskChange'>) => {
    if (preserve(record.observedDiskChange)) {
      return { lastKnownDiskSignature: signature }
    }
    return {
      lastKnownDiskSignature: signature,
      observedDiskChange: undefined,
      externalMutation: record.externalMutation === 'changed' ? undefined : record.externalMutation
    }
  }
  const moved: OpenFile[] = []
  store.setState((state) => {
    let next = state
    const writerStillOpen = state.openFiles.some(
      (file) => viewIds.includes(file.id) && sameEditorSaveResource(state, source, file)
    )
    const seen = new Set<string>()
    for (const file of state.openFiles) {
      const recordId = editorBufferIdOfView(state, file.id)
      if (!sameEditorSaveResource(state, source, file) || seen.has(recordId)) {
        continue
      }
      seen.add(recordId)
      const siblings = editorModelSiblingTabs(state, file)
      const original = siblings.some((peer) => viewIds.includes(peer.id))
      const draft = state.editorDrafts[file.id]
      const isDirty = preserve(file.observedDiskChange)
        ? file.isDirty
        : (draft === undefined ? !original && file.isDirty : draft !== content) ||
          hasPendingEditorBufferChange(state, file.id)
      // A live divergent record must not adopt another record's write as its autosave baseline.
      if (!original && isDirty && writerStillOpen) {
        continue
      }
      const editorDrafts = { ...next.editorDrafts }
      for (const peer of siblings) {
        moved.push(peer)
        if (!isDirty && !discarded) {
          delete editorDrafts[peer.id]
        }
      }
      next = {
        ...next,
        ...writeEditorBuffer(next, file.id, { isDirty, ...afterWrite(file) }),
        editorDrafts
      }
    }
    const editorBufferKept = { ...next.editorBufferKept }
    for (const [key, kept] of Object.entries(editorBufferKept)) {
      const keptKey =
        kept.resourceKey ??
        JSON.stringify([source.mode, source.mirroredFromRuntimeSession === true, key])
      if (
        !resourceKey ||
        keptKey !== resourceKey ||
        !kept.viewIds.some((id) => viewIds.includes(id))
      ) {
        continue
      }
      if (!preserve(kept.record.observedDiskChange) && kept.draft === content) {
        delete editorBufferKept[key]
      } else {
        editorBufferKept[key] = {
          ...kept,
          record: { ...kept.record, ...afterWrite(kept.record) }
        }
      }
    }
    return { ...next, editorBufferKept }
  })
  const currentView = (file: OpenFile): OpenFile | undefined =>
    store
      .getState()
      .openFiles.find(
        (view) => view.id === file.id && sameEditorSaveResource(store.getState(), source, view)
      )
  let stale = false
  for (const previous of moved) {
    const file = currentView(previous)
    if (!file) {
      continue
    }
    if (
      !discarded &&
      file.isDirty &&
      file.externalMutation === 'changed' &&
      viewIds.includes(file.id)
    ) {
      stale = true
    }
    noteEditorBaselineWrite(file.id)
    resumeAutosaveForNonUtf8File(file, store.getState())
    if (previous.externalMutation === 'changed' && !file.externalMutation && !discarded) {
      trackExternalChangeConflictAction(file, 'save_overwrite')
    }
    if (
      file.id !== source.id &&
      !store.getState().openFiles.find((peer) => peer.id === file.id)?.isDirty
    ) {
      // Only the views this save captured can use its text while their disk read refreshes.
      const savedContent = !discarded && viewIds.includes(file.id) ? content : undefined
      notifyEditorFileCacheStale(file.id, savedContent)
    }
  }
  return stale ? 'blocked-stale' : moved.filter(currentView).map((file) => file.id)
}
