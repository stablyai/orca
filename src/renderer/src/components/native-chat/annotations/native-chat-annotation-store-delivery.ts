import {
  isUnconfirmedPriorNativeChatAnnotationDelivery,
  markNativeChatAnnotationDeliveryAdmitted,
  markNativeChatAnnotationDeliveryIssued,
  recoverReturnedNativeChatAnnotationEditor,
  settleNativeChatAnnotationDeliveryRecord,
  withoutReservedNativeChatAnnotations,
  type NativeChatAnnotationDelivery,
  type nativeChatAnnotationDeliveryStorage
} from './native-chat-annotation-delivery'
import {
  nativeChatAnnotationRevision,
  nativeChatAnnotationEditorRevision,
  type nativeChatAnnotationStorage
} from './native-chat-annotation-storage'
import type { NativeChatAnnotationsStore } from './native-chat-annotations-store'

export function createNativeChatAnnotationDeliveryActions(args: {
  storage: ReturnType<typeof nativeChatAnnotationStorage>
  deliveries: ReturnType<typeof nativeChatAnnotationDeliveryStorage>
  persist: () => boolean
  consume: NativeChatAnnotationsStore['consume']
  refresh: () => void
  reportError: (error: unknown) => false
  recordDeliveryReadError: (message: string) => void
  hasPendingEditor: () => boolean
  clearDeletedEditor: () => void
  unconfirmedDeliveryIds: { current: Set<string> }
}): Pick<
  NativeChatAnnotationsStore,
  | 'reserve'
  | 'markDeliveryIssued'
  | 'markDeliveryAdmitted'
  | 'settleDelivery'
  | 'setUnconfirmedDeliveries'
  | 'restoreUnconfirmedDeliveries'
  | 'reportReadError'
> {
  const {
    storage,
    deliveries,
    persist,
    consume,
    refresh,
    reportError,
    recordDeliveryReadError,
    hasPendingEditor,
    clearDeletedEditor,
    unconfirmedDeliveryIds
  } = args
  const recoverReturnedEditor = (delivery: NativeChatAnnotationDelivery) =>
    recoverReturnedNativeChatAnnotationEditor({
      delivery,
      storage,
      hasPendingEditor: hasPendingEditor(),
      clearDeletedEditor
    })
  const settleDelivery: NativeChatAnnotationsStore['settleDelivery'] = (messageId, outcome) => {
    try {
      if (
        !settleNativeChatAnnotationDeliveryRecord(
          deliveries,
          messageId,
          outcome,
          consume,
          recoverReturnedEditor
        )
      ) {
        return false
      }
      unconfirmedDeliveryIds.current.delete(messageId)
      refresh()
      return true
    } catch (error) {
      return reportError(error)
    }
  }
  return {
    reserve: (delivery) => {
      if (!persist()) {
        return false
      }
      try {
        const available = withoutReservedNativeChatAnnotations(storage.read(), deliveries.read())
        const missingNote = delivery.notes.some(
          (note) =>
            !available.notes.some(
              (saved) =>
                saved.id === note.id &&
                nativeChatAnnotationRevision(saved) === nativeChatAnnotationRevision(note)
            )
        )
        if (
          missingNote ||
          (delivery.editor &&
            (!available.editor ||
              nativeChatAnnotationEditorRevision(available.editor) !==
                nativeChatAnnotationEditorRevision(delivery.editor)))
        ) {
          refresh()
          return reportError(new Error('Saved annotations changed in another window.'))
        }
        deliveries.write(delivery)
        refresh()
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    markDeliveryIssued: (messageId, payloadFingerprint) => {
      try {
        const result = markNativeChatAnnotationDeliveryIssued(
          deliveries,
          messageId,
          payloadFingerprint
        )
        if (!result.ok) {
          refresh()
          return result.error ? reportError(new Error(result.error)) : false
        }
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    markDeliveryAdmitted: (messageId) => {
      try {
        const result = markNativeChatAnnotationDeliveryAdmitted(deliveries, messageId)
        if (!result.ok) {
          refresh()
          return reportError(new Error(result.error))
        }
        if (unconfirmedDeliveryIds.current.delete(messageId)) {
          refresh()
        }
        return true
      } catch (error) {
        return reportError(error)
      }
    },
    settleDelivery,
    setUnconfirmedDeliveries: (messageIds) => {
      const next = new Set(messageIds)
      if (
        next.size === unconfirmedDeliveryIds.current.size &&
        [...next].every((id) => unconfirmedDeliveryIds.current.has(id))
      ) {
        return
      }
      unconfirmedDeliveryIds.current = next
      refresh()
    },
    restoreUnconfirmedDeliveries: async (withdraw) => {
      let ok = true
      for (const id of unconfirmedDeliveryIds.current) {
        try {
          if ((await withdraw(id)) !== true) {
            ok = false
            continue
          }
          const { delivery, readError } = deliveries.readOne(id)
          if (readError) {
            return reportError(new Error(readError))
          }
          if (
            unconfirmedDeliveryIds.current.has(id) &&
            delivery &&
            isUnconfirmedPriorNativeChatAnnotationDelivery(delivery) &&
            !settleDelivery(id, 'returned')
          ) {
            ok = false
          }
        } catch {
          // An older or unreachable host cannot rule out late admission.
          ok = false
        }
      }
      return ok
    },
    reportReadError: (message) => {
      recordDeliveryReadError(message)
      refresh()
    }
  }
}
