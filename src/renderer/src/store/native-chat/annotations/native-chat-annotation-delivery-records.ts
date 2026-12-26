import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { readNativeChatAnnotationRecord } from './native-chat-annotation-quarantine'
import {
  isNativeChatAnnotation,
  isNativeChatAnnotationEditor,
  isValidAnnotationKeyPart,
  nativeChatAnnotationStorageError
} from './native-chat-annotation-storage'
import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor
} from './native-chat-annotations-store'

export type NativeChatAnnotationDeliveryOwner = {
  tabId: string
  bootId: string
  at?: number
}

export type NativeChatAnnotationDelivery = {
  messageId: string
  notes: readonly NativeChatAnnotation[]
  editor?: NativeChatAnnotationEditor
  annotationText: string
  payloadFingerprint?: string
  unissued?: NativeChatAnnotationDeliveryOwner
  attempted?: NativeChatAnnotationDeliveryOwner
  returned?: true
}

export const STALE_CROSS_TAB_DELIVERY_MS = 60_000

const TAB_ID_KEY = 'orca:native-chat-annotations:tab-id'
const currentBootId = createBrowserUuid()

export function currentNativeChatAnnotationTabBoot():
  | NativeChatAnnotationDeliveryOwner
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
    return { tabId, bootId: currentBootId, at: Date.now() }
  } catch {
    return undefined
  }
}

export function isStaleUnissuedNativeChatAnnotationDelivery(
  delivery: NativeChatAnnotationDelivery
): boolean {
  if (!delivery.unissued || delivery.returned) {
    return false
  }
  const current = currentNativeChatAnnotationTabBoot()
  return (
    current !== undefined &&
    delivery.unissued.tabId === current.tabId &&
    delivery.unissued.bootId !== current.bootId
  )
}

export function isUnconfirmedPriorNativeChatAnnotationDelivery(
  delivery: NativeChatAnnotationDelivery,
  now = Date.now()
): boolean {
  if (delivery.returned) {
    return false
  }
  const current = currentNativeChatAnnotationTabBoot()
  if (delivery.attempted) {
    if (
      current !== undefined &&
      delivery.attempted.tabId === current.tabId &&
      delivery.attempted.bootId !== current.bootId
    ) {
      return true
    }
    if (
      (current === undefined || delivery.attempted.tabId !== current.tabId) &&
      delivery.attempted.at !== undefined &&
      now - delivery.attempted.at >= STALE_CROSS_TAB_DELIVERY_MS
    ) {
      return true
    }
  }
  if (
    delivery.unissued &&
    (current === undefined || delivery.unissued.tabId !== current.tabId) &&
    delivery.unissued.at !== undefined &&
    now - delivery.unissued.at >= STALE_CROSS_TAB_DELIVERY_MS
  ) {
    return true
  }
  return false
}

function isDeliveryOwner(value: unknown): value is NativeChatAnnotationDeliveryOwner {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tabId' in value &&
    typeof value.tabId === 'string' &&
    value.tabId.length > 0 &&
    'bootId' in value &&
    typeof value.bootId === 'string' &&
    value.bootId.length > 0 &&
    (!('at' in value) ||
      value.at === undefined ||
      (typeof value.at === 'number' && Number.isFinite(value.at)))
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
    (!('unissued' in value) || value.unissued === undefined || isDeliveryOwner(value.unissued)) &&
    (!('attempted' in value) ||
      value.attempted === undefined ||
      isDeliveryOwner(value.attempted)) &&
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
  const readKey = (
    key: string,
    report: (message: string) => void
  ): NativeChatAnnotationDelivery | undefined =>
    readNativeChatAnnotationRecord(
      key,
      quarantinePrefix,
      (entry): entry is NativeChatAnnotationDelivery =>
        isDelivery(entry) && key === keyFor(entry.messageId),
      (error) => {
        report(
          error ? nativeChatAnnotationStorageError(error) : 'Saved annotations could not be read.'
        )
      }
    )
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
        const value = readKey(key, (message) => onReadError?.(message))
        if (value) {
          deliveries.push(value)
        }
      }
      return deliveries
    },
    readOne: (
      messageId: string
    ): { delivery?: NativeChatAnnotationDelivery; readError?: string } => {
      let readError: string | undefined
      const delivery = readKey(keyFor(messageId), (message) => {
        readError ??= message
        onReadError?.(message)
      })
      return {
        ...(delivery ? { delivery } : {}),
        ...(readError ? { readError } : {})
      }
    },
    write: (delivery: NativeChatAnnotationDelivery): void =>
      localStorage.setItem(keyFor(delivery.messageId), JSON.stringify(delivery)),
    remove: (messageId: string): void => localStorage.removeItem(keyFor(messageId))
  }
}
