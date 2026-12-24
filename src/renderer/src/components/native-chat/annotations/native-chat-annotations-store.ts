import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  nativeChatAnnotationDeliveryStorage,
  withoutReservedNativeChatAnnotations
} from './native-chat-annotation-delivery'
import { createNativeChatAnnotationDeliveryActions } from './native-chat-annotation-store-delivery'
import {
  DISABLED_ANNOTATIONS_STORE,
  EMPTY_ANNOTATIONS_SNAPSHOT,
  flushPendingAnnotationEdits,
  overlayPendingAnnotationState,
  stageConsumedAnnotations,
  stageExplicitAnnotationDeletions,
  type NativeChatAnnotation,
  type NativeChatAnnotationEditor,
  type NativeChatAnnotationsSnapshot,
  type NativeChatAnnotationsStore,
  type PendingEditorEdit,
  type PendingNoteEdit
} from './native-chat-annotation-pending'
import {
  isNativeChatAnnotationAnchor,
  isNativeChatAnnotationEditor,
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision,
  nativeChatAnnotationStorage,
  nativeChatAnnotationStorageError
} from './native-chat-annotation-storage'

export type { NativeChatAnnotationAnchor } from './native-chat-annotation-anchor'
export {
  formatNativeChatAnnotations,
  prepareNativeChatAnnotatedMessage
} from './native-chat-annotation-delivery'

export type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot,
  NativeChatAnnotationsStore
} from './native-chat-annotation-pending'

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
  let savedEditorRevision: string | undefined
  let snapshot = EMPTY_ANNOTATIONS_SNAPSHOT
  const pending = new Map<string, PendingNoteEdit>()
  const consumedNotes = new Map<string, NativeChatAnnotation>()
  const consumedEditors = new Map<string, NativeChatAnnotationEditor>()
  const deletedNotes = new Map<string, string>()
  let deletedEditorRevision: string | undefined
  let pendingEditor: PendingEditorEdit | undefined
  const unconfirmedDeliveryIds = { current: new Set<string>() }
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
      // The payload can be durable even if retiring a legacy seed failed afterwards.
      for (const note of next.notes) {
        const edit = pending.get(note.id)
        if (
          edit &&
          nativeChatAnnotationRevision(note) === nativeChatAnnotationRevision(edit.note)
        ) {
          edit.baseRevision = nativeChatAnnotationRevision(note)
        }
      }
      if (
        pendingEditor &&
        next.editor &&
        nativeChatAnnotationEditorRevision(next.editor) ===
          nativeChatAnnotationEditorRevision(pendingEditor.editor)
      ) {
        pendingEditor.baseRevision = nativeChatAnnotationEditorRevision(next.editor)
      }
      savedEditorRevision = next.editor
        ? nativeChatAnnotationEditorRevision(next.editor)
        : undefined
    } catch (error) {
      next = { ...snapshot, persistenceError: nativeChatAnnotationStorageError(error) }
    }
    next = overlayPendingAnnotationState(
      next,
      snapshot.persistenceError,
      pending,
      pendingEditor,
      consumedNotes,
      consumedEditors,
      deletedNotes,
      deletedEditorRevision
    )
    try {
      next = withoutReservedNativeChatAnnotations(next, deliveries.read())
      if (deliveryReadError && !next.persistenceError) {
        next = { ...next, persistenceError: deliveryReadError }
      }
    } catch (error) {
      next = { ...next, persistenceError: nativeChatAnnotationStorageError(error) }
    }
    if (unconfirmedDeliveryIds.current.size > 0) {
      next = { ...next, hasUnconfirmedDelivery: true }
    }
    if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
      snapshot = next
      notify()
    }
  }
  const persist = (allowUnrelatedConflict = false): boolean => {
    try {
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
        deletedNotes,
        deletedEditorRevision,
        writeNote: storage.writeNote,
        writeEditor: storage.writeEditor,
        consumeNote: storage.consumeNote,
        consumeEditor: storage.consumeEditor
      })
      pendingEditor = flushed.pendingEditor
      deletedEditorRevision = flushed.deletedEditorRevision
      if (flushed.conflicted) {
        refresh()
        reportError(new Error('Saved annotations changed in another window.'))
        return allowUnrelatedConflict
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
    return persist(true)
  }
  const deleteExplicit = (
    notes: readonly NativeChatAnnotation[],
    editor?: NativeChatAnnotationEditor
  ): boolean => {
    refresh()
    const staged = stageExplicitAnnotationDeletions(
      notes,
      editor,
      pending,
      pendingEditor,
      deletedNotes,
      deletedEditorRevision
    )
    pendingEditor = staged.pendingEditor
    deletedEditorRevision = staged.deletedEditorRevision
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
      deletedNotes.delete(id)
      persist()
      return true
    },
    remove: (id) => {
      refresh()
      const note = snapshot.notes.find((entry) => entry.id === id)
      if (!note) {
        return false
      }
      deleteExplicit([note])
      return true
    },
    setEditor: (editor) => {
      if (editor !== undefined && !isNativeChatAnnotationEditor(editor)) {
        return false
      }
      if (editor === undefined) {
        refresh()
        deleteExplicit([], snapshot.editor)
      } else {
        if (!pendingEditor) {
          refresh()
        }
        pendingEditor = {
          editor: { ...editor, anchor: { ...editor.anchor }, revision: createBrowserUuid() },
          baseRevision: pendingEditor ? pendingEditor.baseRevision : savedEditorRevision
        }
        deletedEditorRevision = undefined
        persist()
      }
      return true
    },
    consume,
    clear: () => {
      refresh()
      return deleteExplicit(snapshot.notes, snapshot.editor)
    },
    retryPersistence: () => persist(),
    ...createNativeChatAnnotationDeliveryActions({
      storage,
      deliveries,
      persist: () => persist(),
      consume,
      refresh,
      reportError,
      recordDeliveryReadError,
      hasPendingEditor: () => pendingEditor !== undefined,
      clearDeletedEditor: () => {
        deletedEditorRevision = undefined
      },
      unconfirmedDeliveryIds
    })
  }
  stores.set(scopeKey, store)
  return store
}
