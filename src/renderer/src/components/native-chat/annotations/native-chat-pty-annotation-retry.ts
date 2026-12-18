import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor
} from './native-chat-annotations-store'

export type NativeChatPtyAnnotationRetry = {
  scopeKey: string
  notes: readonly NativeChatAnnotation[]
  editor?: NativeChatAnnotationEditor
}

const MAX_RETRY_ENTRIES = 32
const retryByPendingId = new Map<string, NativeChatPtyAnnotationRetry>()
const retryByText = new Map<string, NativeChatPtyAnnotationRetry[]>()

function textKey(scopeKey: string, text: string): string {
  return `${scopeKey}\0${text}`
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= MAX_RETRY_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, value)
}

export function rememberNativeChatPtyAnnotationRetry(
  record: NativeChatPtyAnnotationRetry,
  pendingId: string | undefined,
  text: string
): void {
  if (pendingId) {
    setBounded(retryByPendingId, pendingId, record)
  }
  const key = textKey(record.scopeKey, text)
  const queue = retryByText.get(key) ?? []
  setBounded(retryByText, key, [...queue.slice(-(MAX_RETRY_ENTRIES - 1)), record])
}

export function findNativeChatPtyAnnotationRetry(
  scopeKey: string,
  text: string,
  pendingId?: string
): NativeChatPtyAnnotationRetry | undefined {
  if (pendingId) {
    const byId = retryByPendingId.get(pendingId)
    if (byId && byId.scopeKey === scopeKey) {
      return byId
    }
  }
  return retryByText.get(textKey(scopeKey, text))?.at(0)
}

export function clearNativeChatPtyAnnotationRetry(
  pendingId?: string,
  scopeKey?: string,
  text?: string
): void {
  if (pendingId) {
    retryByPendingId.delete(pendingId)
  }
  if (scopeKey !== undefined && text !== undefined) {
    const key = textKey(scopeKey, text)
    const queue = retryByText.get(key)
    if (!queue || queue.length <= 1) {
      retryByText.delete(key)
    } else {
      retryByText.set(key, queue.slice(1))
    }
  }
}
