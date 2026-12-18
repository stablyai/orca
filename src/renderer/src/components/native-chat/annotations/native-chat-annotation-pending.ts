import {
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision
} from './native-chat-annotation-storage'
import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot,
  NativeChatAnnotationsStore
} from './native-chat-annotations-store'

export const EMPTY_ANNOTATIONS_SNAPSHOT: NativeChatAnnotationsSnapshot = { notes: [] }

export const DISABLED_ANNOTATIONS_STORE: NativeChatAnnotationsStore = {
  getSnapshot: () => EMPTY_ANNOTATIONS_SNAPSHOT,
  subscribe: () => () => {},
  add: () => null,
  update: () => false,
  remove: () => false,
  setEditor: () => false,
  consume: () => false,
  clear: () => false,
  retryPersistence: () => false,
  reserve: () => false,
  markDeliveryIssued: () => false,
  settleDelivery: () => false,
  reportReadError: () => {}
}

export type PendingNoteEdit = { note: NativeChatAnnotation; baseRevision: string | undefined }
export type PendingEditorEdit = {
  editor: NativeChatAnnotationEditor
  baseRevision: string | undefined
}

export function overlayPendingAnnotationState(
  saved: NativeChatAnnotationsSnapshot,
  previousError: string | undefined,
  pending: ReadonlyMap<string, PendingNoteEdit>,
  pendingEditor: PendingEditorEdit | undefined,
  consumedNotes: ReadonlyMap<string, NativeChatAnnotation>,
  consumedEditors: ReadonlyMap<string, NativeChatAnnotationEditor>
): NativeChatAnnotationsSnapshot {
  const notes = new Map(saved.notes.map((note) => [note.id, note]))
  for (const [id, entry] of pending) {
    notes.set(id, entry.note)
  }
  for (const note of consumedNotes.values()) {
    const current = notes.get(note.id)
    if (current && nativeChatAnnotationRevision(current) === nativeChatAnnotationRevision(note)) {
      notes.delete(note.id)
    }
  }
  const hasPending =
    pending.size > 0 || pendingEditor || consumedNotes.size > 0 || consumedEditors.size > 0
  const next: NativeChatAnnotationsSnapshot = {
    ...saved,
    notes: [...notes.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
    ),
    ...(pendingEditor ? { editor: pendingEditor.editor } : {}),
    ...(hasPending && previousError ? { persistenceError: previousError } : {})
  }
  if (
    next.editor === undefined ||
    consumedEditors.has(nativeChatAnnotationEditorRevision(next.editor))
  ) {
    delete next.editor
  }
  return next
}

export function flushPendingAnnotationEdits(args: {
  saved: NativeChatAnnotationsSnapshot
  pending: Map<string, PendingNoteEdit>
  pendingEditor: PendingEditorEdit | undefined
  consumedNotes: Map<string, NativeChatAnnotation>
  consumedEditors: Map<string, NativeChatAnnotationEditor>
  writeNote: (note: NativeChatAnnotation) => void
  writeEditor: (editor: NativeChatAnnotationEditor) => void
  consumeNote: (note: NativeChatAnnotation) => void
  consumeEditor: (editor: NativeChatAnnotationEditor) => void
}): { pendingEditor: PendingEditorEdit | undefined; conflicted: boolean } {
  const { saved, pending, consumedNotes, consumedEditors } = args
  let { pendingEditor } = args
  const savedRevisions = new Map(
    saved.notes.map((note) => [note.id, nativeChatAnnotationRevision(note)])
  )
  let conflicted = false
  for (const [id, entry] of pending) {
    if (savedRevisions.get(id) !== entry.baseRevision) {
      conflicted = true
      continue
    }
    args.writeNote(entry.note)
    pending.delete(id)
  }
  for (const [revision, note] of consumedNotes) {
    args.consumeNote(note)
    consumedNotes.delete(revision)
  }
  for (const [revision, editor] of consumedEditors) {
    args.consumeEditor(editor)
    consumedEditors.delete(revision)
  }
  if (pendingEditor) {
    const savedEditorRev = saved.editor
      ? nativeChatAnnotationEditorRevision(saved.editor)
      : undefined
    if (savedEditorRev !== pendingEditor.baseRevision) {
      conflicted = true
    } else {
      args.writeEditor(pendingEditor.editor)
      pendingEditor = undefined
    }
  }
  return { pendingEditor, conflicted }
}

export function stageConsumedAnnotations(
  notes: readonly NativeChatAnnotation[],
  editor: NativeChatAnnotationEditor | undefined,
  pending: Map<string, PendingNoteEdit>,
  pendingEditor: PendingEditorEdit | undefined,
  consumedNotes: Map<string, NativeChatAnnotation>,
  consumedEditors: Map<string, NativeChatAnnotationEditor>
): PendingEditorEdit | undefined {
  for (const note of notes) {
    const unconfirmed = pending.get(note.id)?.note
    if (
      unconfirmed &&
      nativeChatAnnotationRevision(unconfirmed) === nativeChatAnnotationRevision(note)
    ) {
      pending.delete(note.id)
    }
    consumedNotes.set(JSON.stringify([note.id, nativeChatAnnotationRevision(note)]), note)
  }
  if (!editor) {
    return pendingEditor
  }
  const nextPendingEditor =
    pendingEditor &&
    nativeChatAnnotationEditorRevision(pendingEditor.editor) ===
      nativeChatAnnotationEditorRevision(editor)
      ? undefined
      : pendingEditor
  consumedEditors.set(nativeChatAnnotationEditorRevision(editor), editor)
  return nextPendingEditor
}
