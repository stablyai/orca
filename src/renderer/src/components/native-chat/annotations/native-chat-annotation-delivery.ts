import { getNativeChatAnnotationsStore } from './native-chat-annotations-store'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision,
  type nativeChatAnnotationStorage
} from './native-chat-annotation-storage'
import {
  currentNativeChatAnnotationTabBoot,
  isStaleUnissuedNativeChatAnnotationDelivery,
  isUnconfirmedPriorNativeChatAnnotationDelivery,
  nativeChatAnnotationDeliveryStorage,
  STALE_CROSS_TAB_DELIVERY_MS,
  type NativeChatAnnotationDelivery,
  type NativeChatAnnotationDeliveryOwner
} from './native-chat-annotation-delivery-records'
import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot
} from './native-chat-annotations-store'

export {
  currentNativeChatAnnotationTabBoot,
  isStaleUnissuedNativeChatAnnotationDelivery,
  isUnconfirmedPriorNativeChatAnnotationDelivery,
  nativeChatAnnotationDeliveryStorage,
  STALE_CROSS_TAB_DELIVERY_MS,
  type NativeChatAnnotationDelivery,
  type NativeChatAnnotationDeliveryOwner
}

export function restoreNativeChatAnnotationMessage(
  scopeKey: string,
  messageId: string,
  text: string
): string {
  const store = getNativeChatAnnotationsStore(scopeKey)
  try {
    const { delivery } = nativeChatAnnotationDeliveryStorage(
      scopeKey,
      store.reportReadError
    ).readOne(messageId)
    if (
      delivery?.annotationText &&
      text.trimEnd().endsWith(delivery.annotationText) &&
      store.settleDelivery(messageId, 'returned')
    ) {
      return text.trimEnd().slice(0, -delivery.annotationText.length).trimEnd()
    }
  } catch {
    store.retryPersistence()
  }
  return text
}

export function removeSupersededNativeChatAnnotationDeliveries(
  storage: ReturnType<typeof nativeChatAnnotationDeliveryStorage>,
  accepted: NativeChatAnnotationDelivery
): void {
  for (const delivery of storage.read()) {
    if (
      delivery.messageId === accepted.messageId ||
      (delivery.returned &&
        (delivery.notes.some((note) => accepted.notes.some((sent) => sent.id === note.id)) ||
          (delivery.editor &&
            accepted.editor &&
            nativeChatAnnotationEditorRevision(delivery.editor) ===
              nativeChatAnnotationEditorRevision(accepted.editor))))
    ) {
      storage.remove(delivery.messageId)
    }
  }
}

export function withoutReservedNativeChatAnnotations(
  snapshot: NativeChatAnnotationsSnapshot,
  deliveries: readonly NativeChatAnnotationDelivery[]
): NativeChatAnnotationsSnapshot {
  const notes = new Set(
    deliveries
      .filter((delivery) => !delivery.returned)
      .flatMap((delivery) =>
        delivery.notes.map((note) => JSON.stringify([note.id, nativeChatAnnotationRevision(note)]))
      )
  )
  const editors = new Set(
    deliveries
      .filter((delivery) => !delivery.returned)
      .flatMap((delivery) =>
        delivery.editor ? [nativeChatAnnotationEditorRevision(delivery.editor)] : []
      )
  )
  const result = {
    ...snapshot,
    notes: snapshot.notes.filter(
      (note) => !notes.has(JSON.stringify([note.id, nativeChatAnnotationRevision(note)]))
    )
  }
  if (result.editor && editors.has(nativeChatAnnotationEditorRevision(result.editor))) {
    delete result.editor
  }
  return result
}

export function formatNativeChatAnnotations(
  notes: readonly Pick<NativeChatAnnotation, 'quote' | 'comment'>[]
): string {
  return notes
    .map((note) => `${formatNativeChatQuote(note.quote)}${note.comment.trim()}`)
    .join('\n\n')
}

export function markNativeChatAnnotationDeliveryIssued(
  storage: ReturnType<typeof nativeChatAnnotationDeliveryStorage>,
  messageId: string,
  payloadFingerprint?: string
): { ok: true } | { ok: false; error?: string } {
  const { delivery, readError } = storage.readOne(messageId)
  if (readError) {
    return { ok: false, error: readError }
  }
  if (!delivery || delivery.returned) {
    return { ok: false }
  }
  const { unissued: _unissued, ...rest } = delivery
  const attempted = delivery.attempted ?? currentNativeChatAnnotationTabBoot()
  const next: NativeChatAnnotationDelivery = {
    ...rest,
    ...(attempted ? { attempted } : {}),
    ...(payloadFingerprint !== undefined ? { payloadFingerprint } : {})
  }
  if (
    delivery.unissued !== undefined ||
    delivery.attempted !== next.attempted ||
    next.payloadFingerprint !== delivery.payloadFingerprint
  ) {
    storage.write(next)
  }
  return { ok: true }
}

export function markNativeChatAnnotationDeliveryAdmitted(
  storage: ReturnType<typeof nativeChatAnnotationDeliveryStorage>,
  messageId: string
): { ok: true } | { ok: false; error: string } {
  const { delivery, readError } = storage.readOne(messageId)
  if (readError) {
    return { ok: false, error: readError }
  }
  if (!delivery) {
    return { ok: true }
  }
  if (delivery.unissued !== undefined || delivery.attempted !== undefined) {
    const { unissued: _unissued, attempted: _attempted, ...admitted } = delivery
    storage.write(admitted)
  }
  return { ok: true }
}

export function settleNativeChatAnnotationDeliveryRecord(
  storage: ReturnType<typeof nativeChatAnnotationDeliveryStorage>,
  messageId: string,
  outcome: 'accepted' | 'returned' | 'waiting',
  consume: (notes: readonly NativeChatAnnotation[], editor?: NativeChatAnnotationEditor) => boolean,
  recoverReturnedEditor?: (
    delivery: NativeChatAnnotationDelivery
  ) => Pick<NativeChatAnnotationDelivery, 'notes' | 'editor'>
): boolean {
  const { delivery, readError } = storage.readOne(messageId)
  if (readError) {
    throw new Error(readError)
  }
  if (!delivery) {
    return true
  }
  if (outcome === 'accepted') {
    if (!consume(delivery.notes, delivery.editor)) {
      return false
    }
    removeSupersededNativeChatAnnotationDeliveries(storage, delivery)
  } else if (
    (delivery.returned === true) !== (outcome === 'returned') ||
    delivery.unissued !== undefined ||
    delivery.attempted !== undefined
  ) {
    const { returned: _returned, unissued: _unissued, attempted: _attempted, ...base } = delivery
    if (outcome === 'returned') {
      const recovered =
        !delivery.returned && delivery.editor ? recoverReturnedEditor?.(delivery) : null
      const { editor: _origEditor, ...withoutEditor } = base
      storage.write({
        ...withoutEditor,
        ...(recovered
          ? { notes: recovered.notes, ...(recovered.editor ? { editor: recovered.editor } : {}) }
          : delivery.editor
            ? { editor: delivery.editor }
            : {}),
        returned: true
      })
    } else {
      storage.write(base)
    }
  }
  return true
}

export function recoverReturnedNativeChatAnnotationEditor(args: {
  delivery: NativeChatAnnotationDelivery
  storage: ReturnType<typeof nativeChatAnnotationStorage>
  hasPendingEditor: boolean
  clearDeletedEditor: () => void
}): Pick<NativeChatAnnotationDelivery, 'notes' | 'editor'> {
  const { delivery, storage, hasPendingEditor, clearDeletedEditor } = args
  const returned = delivery.editor
  if (!returned) {
    return { notes: delivery.notes }
  }
  const saved = storage.read()
  const returnedRev = nativeChatAnnotationEditorRevision(returned)
  if (
    !hasPendingEditor &&
    saved.editor &&
    nativeChatAnnotationEditorRevision(saved.editor) === returnedRev
  ) {
    return { notes: delivery.notes, editor: returned }
  }
  if (!hasPendingEditor && !saved.editor) {
    storage.writeEditor(returned)
    clearDeletedEditor()
    return { notes: delivery.notes, editor: returned }
  }
  const comment = returned.comment.trim()
  if (!comment) {
    return { notes: delivery.notes }
  }
  const recoveryId = `returned:${delivery.messageId}`
  const prior = saved.notes.find((note) => note.revision === recoveryId || note.id === recoveryId)
  if (prior) {
    return { notes: [...delivery.notes.filter((note) => note.id !== prior.id), prior] }
  }
  const orig = returned.id ? delivery.notes.find((note) => note.id === returned.id) : undefined
  const savedMatch = returned.id ? saved.notes.find((note) => note.id === returned.id) : undefined
  if (
    orig &&
    savedMatch &&
    nativeChatAnnotationRevision(savedMatch) === nativeChatAnnotationRevision(orig)
  ) {
    const updated: NativeChatAnnotation = {
      ...savedMatch,
      comment,
      revision: recoveryId
    }
    storage.writeNote(updated, nativeChatAnnotationRevision(orig))
    return { notes: delivery.notes.map((note) => (note.id === updated.id ? updated : note)) }
  }
  const recovered: NativeChatAnnotation = {
    ...returned.anchor,
    id: recoveryId,
    revision: recoveryId,
    comment,
    createdAt: Math.max(Date.now(), ...saved.notes.map((entry) => entry.createdAt + 1))
  }
  storage.writeNote(recovered)
  return { notes: [...delivery.notes, recovered] }
}

export function prepareNativeChatAnnotatedMessage(scopeKey: string | undefined, text: string) {
  const store = getNativeChatAnnotationsStore(scopeKey)
  const { notes, editor } = store.getSnapshot()
  const entries = notes.map((note) =>
    note.id === editor?.id && editor.comment.trim() ? { ...note, comment: editor.comment } : note
  )
  if (editor?.comment.trim() && !notes.some((note) => note.id === editor.id)) {
    entries.push({ ...editor.anchor, id: '', createdAt: 0, comment: editor.comment })
  }
  const annotations = formatNativeChatAnnotations(entries)
  return {
    scopeKey,
    hasAnnotations: entries.length > 0,
    annotationText: annotations,
    text: annotations ? [text.trim(), annotations].filter(Boolean).join('\n\n') : text,
    notes,
    editor,
    consume: () => store.consume(notes, editor),
    reserve: (messageId: string, options?: { payloadFingerprint?: string; unissued?: boolean }) => {
      const unissued = options?.unissued ? currentNativeChatAnnotationTabBoot() : undefined
      return store.reserve({
        messageId,
        notes,
        annotationText: annotations,
        ...(editor ? { editor } : {}),
        ...(options?.payloadFingerprint ? { payloadFingerprint: options.payloadFingerprint } : {}),
        ...(unissued ? { unissued } : {})
      })
    },
    markIssued: (messageId: string, payloadFingerprint?: string) =>
      store.markDeliveryIssued(messageId, payloadFingerprint),
    markAdmitted: (messageId: string) => store.markDeliveryAdmitted(messageId),
    release: (messageId: string) => store.settleDelivery(messageId, 'returned'),
    persistenceError: () => store.getSnapshot().persistenceError
  }
}
