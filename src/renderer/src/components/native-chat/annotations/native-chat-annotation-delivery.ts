import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { readNativeChatAnnotationRecord } from './native-chat-annotation-quarantine'
import { getNativeChatAnnotationsStore } from './native-chat-annotations-store'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  isNativeChatAnnotation,
  isNativeChatAnnotationEditor,
  isValidAnnotationKeyPart,
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision,
  nativeChatAnnotationStorageError
} from './native-chat-annotation-storage'
import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot
} from './native-chat-annotations-store'

export type NativeChatAnnotationUnissuedOwner = {
  tabId: string
  bootId: string
}

export type NativeChatAnnotationDelivery = {
  messageId: string
  notes: readonly NativeChatAnnotation[]
  editor?: NativeChatAnnotationEditor
  annotationText: string
  payloadFingerprint?: string
  unissued?: NativeChatAnnotationUnissuedOwner
  returned?: true
}

const TAB_ID_KEY = 'orca:native-chat-annotations:tab-id'
const currentBootId = createBrowserUuid()

export function currentNativeChatAnnotationTabBoot():
  | NativeChatAnnotationUnissuedOwner
  | undefined {
  try {
    if (typeof sessionStorage === 'undefined') {
      return undefined
    }
    let tabId = sessionStorage.getItem(TAB_ID_KEY)
    if (!tabId) {
      tabId = createBrowserUuid()
      sessionStorage.setItem(TAB_ID_KEY, tabId)
    }
    return { tabId, bootId: currentBootId }
  } catch {
    return undefined
  }
}

export function isStaleUnissuedNativeChatAnnotationDelivery(
  delivery: NativeChatAnnotationDelivery
): boolean {
  if (!delivery.unissued) {
    return false
  }
  const current = currentNativeChatAnnotationTabBoot()
  return (
    current !== undefined &&
    delivery.unissued.tabId === current.tabId &&
    delivery.unissued.bootId !== current.bootId
  )
}

function isUnissuedOwner(value: unknown): value is NativeChatAnnotationUnissuedOwner {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tabId' in value &&
    typeof value.tabId === 'string' &&
    value.tabId.length > 0 &&
    'bootId' in value &&
    typeof value.bootId === 'string' &&
    value.bootId.length > 0
  )
}

function isDelivery(value: unknown): value is NativeChatAnnotationDelivery {
  return (
    typeof value === 'object' &&
    value !== null &&
    'messageId' in value &&
    isValidAnnotationKeyPart(value.messageId) &&
    'notes' in value &&
    Array.isArray(value.notes) &&
    value.notes.every(isNativeChatAnnotation) &&
    'annotationText' in value &&
    typeof value.annotationText === 'string' &&
    (!('payloadFingerprint' in value) ||
      value.payloadFingerprint === undefined ||
      typeof value.payloadFingerprint === 'string') &&
    (!('unissued' in value) || value.unissued === undefined || isUnissuedOwner(value.unissued)) &&
    (!('returned' in value) || value.returned === true) &&
    (!('editor' in value) || isNativeChatAnnotationEditor(value.editor))
  )
}

export function nativeChatAnnotationDeliveryStorage(
  scopeKey: string,
  onReadError?: (message: string) => void
) {
  const prefix = `orca:native-chat-annotations:v2:${encodeURIComponent(scopeKey)}:delivery:`
  const quarantinePrefix = `orca:native-chat-annotations:v2:${encodeURIComponent(scopeKey)}:quarantine:`
  const keyFor = (id: string): string => `${prefix}${encodeURIComponent(id)}`
  return {
    read: (): NativeChatAnnotationDelivery[] => {
      const keys = Array.from({ length: localStorage.length }, (_, index) =>
        localStorage.key(index)
      )
      const deliveries: NativeChatAnnotationDelivery[] = []
      for (const key of keys) {
        if (!key?.startsWith(prefix)) {
          continue
        }
        const value = readNativeChatAnnotationRecord(
          key,
          quarantinePrefix,
          (entry): entry is NativeChatAnnotationDelivery =>
            isDelivery(entry) && key === keyFor(entry.messageId),
          (error) => {
            onReadError?.(
              error
                ? nativeChatAnnotationStorageError(error)
                : 'Saved annotations could not be read.'
            )
          }
        )
        if (value) {
          deliveries.push(value)
        }
      }
      return deliveries
    },
    write: (delivery: NativeChatAnnotationDelivery): void =>
      localStorage.setItem(keyFor(delivery.messageId), JSON.stringify(delivery)),
    remove: (messageId: string): void => localStorage.removeItem(keyFor(messageId))
  }
}

export function restoreNativeChatAnnotationMessage(
  scopeKey: string,
  messageId: string,
  text: string
): string {
  const store = getNativeChatAnnotationsStore(scopeKey)
  try {
    const delivery = nativeChatAnnotationDeliveryStorage(scopeKey, store.reportReadError)
      .read()
      .find((entry) => entry.messageId === messageId)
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
): void {
  const delivery = storage.read().find((entry) => entry.messageId === messageId)
  if (!delivery) {
    return
  }
  const { unissued: _unissued, ...rest } = delivery
  const next: NativeChatAnnotationDelivery = {
    ...rest,
    ...(payloadFingerprint !== undefined ? { payloadFingerprint } : {})
  }
  if (delivery.unissued !== undefined || next.payloadFingerprint !== delivery.payloadFingerprint) {
    storage.write(next)
  }
}

export function settleNativeChatAnnotationDeliveryRecord(
  storage: ReturnType<typeof nativeChatAnnotationDeliveryStorage>,
  messageId: string,
  outcome: 'accepted' | 'returned' | 'waiting',
  consume: (notes: readonly NativeChatAnnotation[], editor?: NativeChatAnnotationEditor) => boolean
): boolean {
  const delivery = storage.read().find((entry) => entry.messageId === messageId)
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
    (outcome === 'returned' && delivery.unissued !== undefined)
  ) {
    const { returned: _returned, unissued: _unissued, ...waiting } = delivery
    storage.write(outcome === 'returned' ? { ...waiting, returned: true } : waiting)
  }
  return true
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
    hasAnnotations: entries.length > 0,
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
    release: (messageId: string) => store.settleDelivery(messageId, 'returned'),
    persistenceError: () => store.getSnapshot().persistenceError
  }
}
