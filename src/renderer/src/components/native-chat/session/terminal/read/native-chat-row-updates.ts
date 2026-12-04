import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { boundNativeChatWindow } from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'
import type { ReadState } from './native-chat-live-session-contract'

export const NO_NATIVE_CHAT_ROW_UPDATES: ReadonlyMap<string, NativeChatMessage> = new Map()
const EMPTY_MESSAGES: readonly NativeChatMessage[] = []

/** Applies in-place row rewrites, keeping the map bounded to the live window size. */
export function mergeBoundedRowUpdates(
  current: ReadonlyMap<string, NativeChatMessage>,
  incoming: readonly NativeChatMessage[],
  maxEntries: number
): ReadonlyMap<string, NativeChatMessage> {
  if (incoming.length === 0) {
    return current
  }
  const next = new Map(current)
  for (const message of incoming) {
    next.delete(message.id)
    next.set(message.id, message)
  }
  while (next.size > maxEntries) {
    const oldest = next.keys().next()
    if (oldest.done) {
      break
    }
    next.delete(oldest.value)
  }
  return next
}

/** Trims a ready read state back to the initial window (dropping base when appends were trimmed). */
export function trimReadWindow(
  current: ReadState,
  trimmedAppend: boolean,
  limit: number
): ReadState {
  if (current.phase !== 'ready') {
    return current
  }
  const messages = trimmedAppend ? [] : boundNativeChatWindow(current.messages, limit)
  return messages === current.messages ? current : { ...current, messages }
}

/** Retains only rewrites whose rows remain in the trimmed window. */
export function pruneRowUpdates(
  current: ReadonlyMap<string, NativeChatMessage>,
  read: ReadState,
  trimmedAppend: boolean,
  survivingAppended: readonly NativeChatMessage[],
  limit: number
): ReadonlyMap<string, NativeChatMessage> {
  if (current.size === 0) {
    return current
  }
  const survivingBase =
    read.phase === 'ready' && !trimmedAppend
      ? boundNativeChatWindow(read.messages, limit)
      : EMPTY_MESSAGES
  const survivingIds = new Set<string>()
  for (const message of survivingBase) {
    survivingIds.add(message.id)
  }
  for (const message of survivingAppended) {
    survivingIds.add(message.id)
  }
  let pruned = false
  const next = new Map<string, NativeChatMessage>()
  for (const [id, message] of current) {
    if (survivingIds.has(id)) {
      next.set(id, message)
    } else {
      pruned = true
    }
  }
  return pruned ? (next.size === 0 ? NO_NATIVE_CHAT_ROW_UPDATES : next) : current
}
