import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { NativeChatAnnotationAnchor } from './native-chat-annotation-anchor'
import {
  markNativeChatAnnotationDeliveryIssued,
  nativeChatAnnotationDeliveryStorage,
  settleNativeChatAnnotationDeliveryRecord,
  withoutReservedNativeChatAnnotations,
  type NativeChatAnnotationDelivery
} from './native-chat-annotation-delivery'
import {
  DISABLED_ANNOTATIONS_STORE,
  EMPTY_ANNOTATIONS_SNAPSHOT,
  flushPendingAnnotationEdits,
  overlayPendingAnnotationState,
  stageConsumedAnnotations,
  type PendingEditorEdit,
  type PendingNoteEdit
} from './native-chat-annotation-pending'
import {
  isNativeChatAnnotationAnchor,
  isNativeChatAnnotationEditor,
  nativeChatAnnotationRevision,
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationStorageError,
  nativeChatAnnotationStorage
} from './native-chat-annotation-storage'

export type { NativeChatAnnotationAnchor } from './native-chat-annotation-anchor'
export {
  formatNativeChatAnnotations,
  prepareNativeChatAnnotatedMessage
} from './native-chat-annotation-delivery'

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
  settleDelivery: (messageId: string, outcome: 'accepted' | 'returned' | 'waiting') => boolean
  reportReadError: (message: string) => void
}

const stores = new Map<string, NativeChatAnnotationsStore>()

export function getNativeChatAnnotationsStore(scopeKey?: string): NativeChatAnnotationsStore {
  if (!scopeKey) {
    return DISABLED_ANNOTATIONS_STORE
  }
  const existing = stores.get(scopeKey)
  if (existing) {
    return existing
  }
  const storage = nativeChatAnnotationStorage(scopeKey)
  let deliveryReadError: string | undefined
  let snapshot = EMPTY_ANNOTATIONS_SNAPSHOT
  const pending = new Map<string, PendingNoteEdit>()
  const consumedNotes = new Map<string, NativeChatAnnotation>()
  const consumedEditors = new Map<string, NativeChatAnnotationEditor>()
  let pendingEditor: PendingEditorEdit | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => listeners.forEach((listener) => listener())
  const reportError = (error: unknown): false => {
    snapshot = { ...snapshot, persistenceError: nativeChatAnnotationStorageError(error) }
    notify()
    return false
  }
  const recordDeliveryReadError = (message: string): void => {
    deliveryReadError ??= message
  }
  const deliveries = nativeChatAnnotationDeliveryStorage(scopeKey, recordDeliveryReadError)
  const refresh = (): void => {
    let next: NativeChatAnnotationsSnapshot
    try {
      next = storage.read()
    } catch (error) {
      next = { ...snapshot, persistenceError: nativeChatAnnotationStorageError(error) }
    }
    next = overlayPendingAnnotationState(
      next,
      snapshot.persistenceError,
      pending,
      pendingEditor,
      consumedNotes,
      consumedEditors
    )
    try {
      next = withoutReservedNativeChatAnnotations(next, deliveries.read())
      if (deliveryReadError && !next.persistenceError) {
        next = { ...next, persistenceError: deliveryReadError }
      }
    } catch (error) {
      next = { ...next, persistenceError: nativeChatAnnotationStorageError(error) }
    }
    if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
      snapshot = next
      notify()
    }
  }
  const persist = (): boolean => {
    try {
      // Migrate before mutating; a failed migration must leave the legacy copy intact.
      deliveryReadError = undefined
      const saved = storage.read(true)
      deliveries.read()
      if (saved.persistenceError || deliveryReadError) {
        throw new Error(saved.persistenceError ?? deliveryReadError)
      }
      const flushed = flushPendingAnnotationEdits({
        saved,
        pending,
        pendingEditor,
        consumedNotes,
        consumedEditors,
        writeNote: storage.writeNote,
        writeEditor: storage.writeEditor,
        consumeNote: storage.consumeNote,
        consumeEditor: storage.consumeEditor
      })
      pendingEditor = flushed.pendingEditor
      if (flushed.conflicted) {
        throw new Error('Saved annotations changed in another window.')
      }
      refresh()
      return true
    } catch (error) {
      refresh()
      return reportError(error)
    }
  }
  const consume: NativeChatAnnotationsStore['consume'] = (notes, editor) => {
    refresh()
    pendingEditor = stageConsumedAnnotations(
      notes,
      editor,
      pending,
      pendingEditor,
      consumedNotes,
      consumedEditors
    )
    return persist()
  }
  const onStorage = (event: StorageEvent): void => {
    if (storage.matches(event.key)) {
      refresh()
    }
  }
  refresh()
  const store: NativeChatAnnotationsStore = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        window.addEventListener('storage', onStorage)
        refresh()
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          window.removeEventListener('storage', onStorage)
        }
      }
    },
    add: (anchor, comment) => {
      if (!isNativeChatAnnotationAnchor(anchor) || !comment.trim()) {
        return null
      }
      refresh()
      const note: NativeChatAnnotation = {
        ...anchor,
        id: createBrowserUuid(),
        revision: createBrowserUuid(),
        comment: comment.trim(),
        createdAt: Math.max(Date.now(), ...snapshot.notes.map((entry) => entry.createdAt + 1))
      }
      pending.set(note.id, { note, baseRevision: undefined })
      persist()
      return note
    },
    update: (id, comment) => {
      refresh()
      const note = snapshot.notes.find((entry) => entry.id === id)
      if (!note || !comment.trim()) {
        return false
      }
      const existingPending = pending.get(id)
      pending.set(id, {
        note: { ...note, comment: comment.trim(), revision: createBrowserUuid() },
        baseRevision: existingPending
          ? existingPending.baseRevision
          : nativeChatAnnotationRevision(note)
      })
      persist()
      return true
    },
    remove: (id) => {
      refresh()
      const note = snapshot.notes.find((entry) => entry.id === id)
      if (!note) {
        return false
      }
      consume([note])
      return true
    },
    setEditor: (editor) => {
      if (editor !== undefined && !isNativeChatAnnotationEditor(editor)) {
        return false
      }
      if (editor === undefined) {
        refresh()
        consume([], snapshot.editor)
      } else {
        if (!pendingEditor) {
          refresh()
        }
        pendingEditor = {
          editor: { ...editor, anchor: { ...editor.anchor }, revision: createBrowserUuid() },
          baseRevision: pendingEditor
            ? pendingEditor.baseRevision
            : snapshot.editor
              ? nativeChatAnnotationEditorRevision(snapshot.editor)
              : undefined
        }
        persist()
      }
      return true
    },
    consume,
    clear: () => {
      refresh()
      return consume(snapshot.notes, snapshot.editor)
    },
    retryPersistence: persist,
    reserve: (delivery) => {
      if (!persist()) {
        return false
      }
      try {
        deliveries.write(delivery)
        refresh()
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    markDeliveryIssued: (messageId, payloadFingerprint) => {
      try {
        markNativeChatAnnotationDeliveryIssued(deliveries, messageId, payloadFingerprint)
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    settleDelivery: (messageId, outcome) => {
      try {
        if (!settleNativeChatAnnotationDeliveryRecord(deliveries, messageId, outcome, consume)) {
          return false
        }
        refresh()
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    reportReadError: (message) => {
      recordDeliveryReadError(message)
      refresh()
    }
  }
  stores.set(scopeKey, store)
  return store
}
