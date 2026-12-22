import {
  getNativeChatAnnotationsStore,
  type NativeChatAnnotation,
  type NativeChatAnnotationAnchor,
  type NativeChatAnnotationEditor
} from './native-chat-annotations-store'
import { nativeChatAnnotationEditorRevision } from './native-chat-annotation-storage'

function sameAnchor(a: NativeChatAnnotationAnchor, b: NativeChatAnnotationAnchor): boolean {
  return (
    a.messageId === b.messageId &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset &&
    a.detailsIndex === b.detailsIndex &&
    a.quote === b.quote
  )
}

export type NativeChatPtyAnnotationRetry = {
  scopeKey: string
  notes: readonly NativeChatAnnotation[]
  editor?: NativeChatAnnotationEditor
  annotationText?: string
}

type StoredRetryEntry = {
  record: NativeChatPtyAnnotationRetry
  text: string
}

const MAX_RETRY_ENTRIES = 32
const retryByPendingId = new Map<string, StoredRetryEntry>()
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
    setBounded(retryByPendingId, pendingId, { record, text })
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
    const byId = retryByPendingId.get(pendingId)?.record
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
  let effectiveScope = scopeKey
  let effectiveText = text
  if (pendingId) {
    const stored = retryByPendingId.get(pendingId)
    retryByPendingId.delete(pendingId)
    if (stored && effectiveScope === undefined && effectiveText === undefined) {
      effectiveScope = stored.record.scopeKey
      effectiveText = stored.text
    }
  }
  if (effectiveScope !== undefined && effectiveText !== undefined) {
    const key = textKey(effectiveScope, effectiveText)
    const queue = retryByText.get(key)
    if (!queue || queue.length <= 1) {
      retryByText.delete(key)
    } else {
      retryByText.set(key, queue.slice(1))
    }
  }
}

export function restoreNativeChatPtyAnnotationMessage(pendingId: string, text: string): string {
  const stored = retryByPendingId.get(pendingId)
  const record = stored?.record
  if (!record?.annotationText || !text.trimEnd().endsWith(record.annotationText)) {
    return text
  }
  const snapshot = getNativeChatAnnotationsStore(record.scopeKey).getSnapshot()
  const editorRetained =
    record.editor !== undefined &&
    ((snapshot.editor !== undefined &&
      (nativeChatAnnotationEditorRevision(snapshot.editor) ===
        nativeChatAnnotationEditorRevision(record.editor) ||
        (record.editor.id !== undefined && snapshot.editor.id === record.editor.id) ||
        sameAnchor(snapshot.editor.anchor, record.editor.anchor))) ||
      snapshot.notes.some(
        (note) =>
          (record.editor?.id !== undefined && note.id === record.editor.id) ||
          sameAnchor(note, record.editor!.anchor)
      ))
  const retainedInStore =
    record.notes.some((note) => snapshot.notes.some((current) => current.id === note.id)) ||
    editorRetained
  if (!retainedInStore) {
    return text
  }
  return text.trimEnd().slice(0, -record.annotationText.length).trimEnd()
}
