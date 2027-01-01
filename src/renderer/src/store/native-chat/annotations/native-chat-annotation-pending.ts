import type { NativeChatAnnotationDelivery } from './native-chat-annotation-delivery-records'
import {
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision
} from './native-chat-annotation-storage'

export type NativeChatAnnotationAnchor = {
  quote: string
  messageId: string
  startOffset: number
  endOffset?: number
  detailsIndex?: number
}

export type NativeChatAnnotation = NativeChatAnnotationAnchor & {
  id: string
  comment: string
  createdAt: number
  revision?: string
}

export type NativeChatAnnotationEditor = {
  anchor: NativeChatAnnotationAnchor
  id?: string
  comment: string
  revision?: string
}

export type NativeChatAnnotationsSnapshot = {
  notes: readonly NativeChatAnnotation[]
  editor?: NativeChatAnnotationEditor
  persistenceError?: string
  hasUnconfirmedDelivery?: boolean
}

export type NativeChatAnnotationsStore = {
  getSnapshot: () => NativeChatAnnotationsSnapshot
  subscribe: (listener: () => void) => () => void
  add: (anchor: NativeChatAnnotationAnchor, comment: string) => NativeChatAnnotation | null
  update: (id: string, comment: string) => boolean
  remove: (id: string) => boolean
  setEditor: (editor: NativeChatAnnotationEditor | undefined) => boolean
  consume: (notes: readonly NativeChatAnnotation[], editor?: NativeChatAnnotationEditor) => boolean
  clear: () => boolean
  retryPersistence: () => boolean
  reserve: (delivery: NativeChatAnnotationDelivery) => boolean
  markDeliveryIssued: (messageId: string, payloadFingerprint?: string) => boolean
  markDeliveryAdmitted: (messageId: string) => boolean
  settleDelivery: (messageId: string, outcome: 'accepted' | 'returned' | 'waiting') => boolean
  setUnconfirmedDeliveries: (messageIds: readonly string[]) => void
  restoreUnconfirmedDeliveries: (
    withdraw: (messageId: string) => Promise<boolean>
  ) => Promise<boolean>
  reportReadError: (message: string) => void
}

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
  markDeliveryAdmitted: () => false,
  settleDelivery: () => false,
  setUnconfirmedDeliveries: () => {},
  restoreUnconfirmedDeliveries: async () => false,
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
  consumedEditors: ReadonlyMap<string, NativeChatAnnotationEditor>,
  deletedNotes: ReadonlyMap<string, string>,
  deletedEditorRevision: string | undefined
): NativeChatAnnotationsSnapshot {
  const notes = new Map(saved.notes.map((note) => [note.id, note]))
  for (const [id, expectedRevision] of deletedNotes) {
    const current = notes.get(id)
    if (current && nativeChatAnnotationRevision(current) === expectedRevision) {
      notes.delete(id)
    }
  }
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
    pending.size > 0 ||
    pendingEditor !== undefined ||
    consumedNotes.size > 0 ||
    consumedEditors.size > 0 ||
    deletedNotes.size > 0 ||
    deletedEditorRevision !== undefined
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
    consumedEditors.has(nativeChatAnnotationEditorRevision(next.editor)) ||
    (!pendingEditor &&
      deletedEditorRevision !== undefined &&
      nativeChatAnnotationEditorRevision(next.editor) === deletedEditorRevision)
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
  deletedNotes: Map<string, string>
  deletedEditorRevision: string | undefined
  writeNote: (note: NativeChatAnnotation, supersedes?: string) => void
  writeEditor: (editor: NativeChatAnnotationEditor, supersedes?: string) => void
  consumeNote: (note: NativeChatAnnotation) => void
  consumeEditor: (editor: NativeChatAnnotationEditor) => void
}): {
  pendingEditor: PendingEditorEdit | undefined
  deletedEditorRevision: string | undefined
  conflicted: boolean
} {
  const { saved, pending, consumedNotes, consumedEditors, deletedNotes } = args
  let { pendingEditor, deletedEditorRevision } = args
  const savedById = new Map(saved.notes.map((note) => [note.id, note]))
  const savedRevisions = new Map(
    saved.notes.map((note) => [note.id, nativeChatAnnotationRevision(note)])
  )
  let conflicted = false
  for (const [id, entry] of pending) {
    if (savedRevisions.get(id) !== entry.baseRevision) {
      conflicted = true
      continue
    }
    args.writeNote(entry.note, entry.baseRevision)
    pending.delete(id)
  }
  for (const [id, expectedRevision] of deletedNotes) {
    const savedNote = savedById.get(id)
    if (savedNote && nativeChatAnnotationRevision(savedNote) === expectedRevision) {
      args.consumeNote(savedNote)
    }
    deletedNotes.delete(id)
  }
  if (deletedEditorRevision !== undefined) {
    if (
      saved.editor &&
      nativeChatAnnotationEditorRevision(saved.editor) === deletedEditorRevision
    ) {
      args.consumeEditor(saved.editor)
    }
    deletedEditorRevision = undefined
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
      args.writeEditor(pendingEditor.editor, pendingEditor.baseRevision)
      pendingEditor = undefined
    }
  }
  return { pendingEditor, deletedEditorRevision, conflicted }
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

export function stageExplicitAnnotationDeletions(
  notes: readonly NativeChatAnnotation[],
  editor: NativeChatAnnotationEditor | undefined,
  pending: Map<string, PendingNoteEdit>,
  pendingEditor: PendingEditorEdit | undefined,
  deletedNotes: Map<string, string>,
  deletedEditorRevision: string | undefined
): { pendingEditor: PendingEditorEdit | undefined; deletedEditorRevision: string | undefined } {
  for (const note of notes) {
    const existing = pending.get(note.id)
    if (
      existing &&
      nativeChatAnnotationRevision(existing.note) === nativeChatAnnotationRevision(note)
    ) {
      pending.delete(note.id)
      if (existing.baseRevision !== undefined) {
        deletedNotes.set(note.id, existing.baseRevision)
      }
    } else {
      deletedNotes.set(note.id, nativeChatAnnotationRevision(note))
    }
  }
  if (!editor) {
    return { pendingEditor, deletedEditorRevision }
  }
  if (
    pendingEditor &&
    nativeChatAnnotationEditorRevision(pendingEditor.editor) ===
      nativeChatAnnotationEditorRevision(editor)
  ) {
    const nextDeleted = pendingEditor.baseRevision ?? deletedEditorRevision
    return { pendingEditor: undefined, deletedEditorRevision: nextDeleted }
  }
  return {
    pendingEditor,
    deletedEditorRevision: nativeChatAnnotationEditorRevision(editor)
  }
}
