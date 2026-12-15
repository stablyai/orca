import type { OpenFile } from '../types/open-file'
import { openFileIndex } from '../tabs/workspace-editor-files'
import {
  EDITOR_BUFFER_FIELDS,
  invalidateEditorBufferRecord,
  stripEditorBufferTransientFields,
  type EditorBufferRecord,
  type EditorBufferRecords
} from './editor-buffer-record'
import type { EditorBufferJoinSide } from './editor-buffer-join'
import type { EditorBufferKeptRecords } from './editor-buffer-kept'
import type { EditorBufferDetachments, EditorBufferViewIndex } from './editor-buffer-views'

export type EditorBufferReconcileState = EditorBufferViewIndex & {
  openFiles: OpenFile[]
  editorBuffers: EditorBufferRecords
  editorDrafts: Record<string, string>
  editorBufferDetached: EditorBufferDetachments
  editorBufferKept: EditorBufferKeptRecords
}

type Drafts = Record<string, string>

export class ReconcileWrite {
  records: EditorBufferRecords
  drafts: Drafts
  kept: EditorBufferKeptRecords
  readonly mirrors = new Map<string, EditorBufferRecord>()

  constructor(private readonly input: EditorBufferReconcileState) {
    this.records = input.editorBuffers
    this.drafts = input.editorDrafts
    this.kept = input.editorBufferKept
  }

  setKept(recordId: string, entry: EditorBufferKeptRecords[string] | undefined): void {
    this.kept = this.kept === this.input.editorBufferKept ? { ...this.kept } : this.kept
    if (entry) {
      this.kept[recordId] = entry
    } else {
      delete this.kept[recordId]
    }
  }

  setRecord(recordId: string, record: EditorBufferRecord): void {
    if (this.records[recordId] === record) {
      return
    }
    this.records = this.records === this.input.editorBuffers ? { ...this.records } : this.records
    this.records[recordId] = record
  }

  showView(viewId: string, side: EditorBufferJoinSide): void {
    this.mirrors.set(viewId, side.record)
    if (this.drafts[viewId] === side.draft) {
      return
    }
    this.drafts = this.drafts === this.input.editorDrafts ? { ...this.drafts } : this.drafts
    if (side.draft === undefined) {
      delete this.drafts[viewId]
    } else {
      this.drafts[viewId] = side.draft
    }
  }

  /** The views whose mirror fields now differ from their record, keyed by view id. */
  viewMirrors(): ReadonlyMap<string, EditorBufferRecord> {
    const changed = new Map<string, EditorBufferRecord>()
    for (const file of this.input.openFiles) {
      const record = this.mirrors.get(file.id)
      if (record && !EDITOR_BUFFER_FIELDS.every((field) => Object.is(file[field], record[field]))) {
        changed.set(file.id, record)
      }
    }
    return changed
  }
}

/** Reconcile output: `viewMirrors` names content updates only, so `openFiles` membership stays put. */
export type EditorBufferReconcileResult = Omit<EditorBufferReconcileState, 'openFiles'> & {
  viewMirrors: ReadonlyMap<string, EditorBufferRecord>
}

export function showEditorBufferView(
  file: OpenFile,
  record: EditorBufferRecord | undefined
): OpenFile {
  return record ? { ...file, ...stripEditorBufferTransientFields(record) } : file
}

/** The state after a reconcile, with `openFiles` as the caller wrote it and moved reload nonces aligned. */
export function reconciledEditorBufferState(
  result: EditorBufferReconcileResult,
  openFiles: OpenFile[],
  previous?: Pick<EditorBufferReconcileState, 'openFiles' | 'editorBufferIdOf'>
): EditorBufferReconcileState {
  const next: EditorBufferReconcileState = { ...result, openFiles }
  return previous
    ? alignMovedReloadNonces(previous.openFiles, previous.editorBufferIdOf, next)
    : next
}

/** Keeps a fresh fileContentReloadNonce aligned with a record rekeyed or attached in the same store write. */
export function alignMovedReloadNonces(
  previousOpenFiles: readonly OpenFile[],
  previousIdOf: Readonly<Record<string, string>>,
  next: EditorBufferReconcileState
): EditorBufferReconcileState {
  if (next.openFiles === previousOpenFiles) {
    return next
  }
  const prevById = openFileIndex(previousOpenFiles)
  let openFiles: OpenFile[] | undefined
  let editorBuffers = next.editorBuffers
  for (let i = 0; i < next.openFiles.length; i += 1) {
    const file = next.openFiles[i]
    const nonce = file.fileContentReloadNonce
    const nextRecordId = next.editorBufferIdOf[file.id]
    const record = nextRecordId ? editorBuffers[nextRecordId] : undefined
    const prev = prevById.get(file.id)
    if (
      nonce === undefined ||
      !record ||
      !prev ||
      prev.fileContentReloadNonce === nonce ||
      nextRecordId === previousIdOf[file.id] ||
      record.diskOrder === nonce
    ) {
      continue
    }
    if (record.diskOrder < nonce) {
      editorBuffers =
        invalidateEditorBufferRecord(editorBuffers, nextRecordId, nonce)?.editorBuffers ??
        editorBuffers
    } else {
      openFiles ??= [...next.openFiles]
      openFiles[i] = { ...file, fileContentReloadNonce: record.diskOrder }
    }
  }
  return !openFiles && editorBuffers === next.editorBuffers
    ? next
    : { ...next, ...(openFiles ? { openFiles } : {}), editorBuffers }
}

export class IndexBuilder {
  readonly idOf: Record<string, string> = {}
  readonly views: Record<string, string[]> = {}

  place(viewId: string, recordId: string): void {
    this.idOf[viewId] = recordId
    ;(this.views[recordId] ??= []).push(viewId)
  }

  move(from: string, to: string): void {
    for (const viewId of this.views[from] ?? []) {
      this.place(viewId, to)
    }
    delete this.views[from]
  }

  build(): EditorBufferViewIndex {
    for (const [recordId, viewIds] of Object.entries(this.views)) {
      if (viewIds.length === 0) {
        delete this.views[recordId]
      }
    }
    return { editorBufferIdOf: this.idOf, editorBufferViews: this.views }
  }
}

export function sameIndex(a: EditorBufferViewIndex, b: EditorBufferViewIndex): boolean {
  const aIds = Object.keys(a.editorBufferIdOf)
  const aRecords = Object.keys(a.editorBufferViews)
  return (
    aIds.length === Object.keys(b.editorBufferIdOf).length &&
    aIds.every((id) => b.editorBufferIdOf[id] === a.editorBufferIdOf[id]) &&
    aRecords.length === Object.keys(b.editorBufferViews).length &&
    aRecords.every((id) => {
      const other = b.editorBufferViews[id]
      const own = a.editorBufferViews[id]
      return other?.length === own.length && own.every((view, index) => other[index] === view)
    })
  )
}

export function sameDetachments(a: EditorBufferDetachments, b: EditorBufferDetachments): boolean {
  const ids = Object.keys(a)
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id])
}
