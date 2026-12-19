import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  isNativeChatOversizedPlaceholder,
  nativeChatBoundedMessageId,
  nativeChatRowMatchesOversizedPlaceholder
} from '../../../../../../../shared/native-chat/transcript/messages/native-chat-oversized-placeholder'
import { boundNativeChatWindow } from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'
import type { ReadState } from './native-chat-live-session-contract'

export const NO_NATIVE_CHAT_ROW_UPDATES: ReadonlyMap<string, NativeChatMessage> = new Map()
export const EMPTY_NATIVE_CHAT_MESSAGES: readonly NativeChatMessage[] = []

let subscriptionCounter = 0

export function nextNativeChatSubscriptionId(): string {
  subscriptionCounter += 1
  return `native-chat-${subscriptionCounter}-${Date.now()}`
}

export function formatNativeChatSourceKey(args: {
  paneKey: string
  runtimeEnvironmentId?: string | null
  agent: string
  sessionId: string | null
  transcriptPath?: string | null
}): string {
  return JSON.stringify([
    args.paneKey,
    args.runtimeEnvironmentId ?? null,
    args.agent,
    args.sessionId,
    args.transcriptPath ?? null
  ])
}

/** Applies in-place row rewrites for currently held rows only, pruning any ids evicted from the window. */
export function mergeBoundedRowUpdates(
  current: ReadonlyMap<string, NativeChatMessage>,
  incoming: readonly NativeChatMessage[],
  baseMessages: readonly NativeChatMessage[],
  liveIndexById: ReadonlyMap<string, number>,
  liveMessages: readonly NativeChatMessage[] = EMPTY_NATIVE_CHAT_MESSAGES
): ReadonlyMap<string, NativeChatMessage> {
  if (incoming.length === 0) {
    return current
  }
  const baseIds = new Set<string>()
  const placeholders: NativeChatMessage[] = []
  const boundedIds = new Map<string, NativeChatMessage>()
  const rememberHeld = (message: NativeChatMessage): void => {
    const boundedId = nativeChatBoundedMessageId(message)
    if (boundedId !== message.id && !boundedIds.has(boundedId)) {
      boundedIds.set(boundedId, message)
    }
  }
  for (const message of baseMessages) {
    baseIds.add(message.id)
    rememberHeld(message)
    if (isNativeChatOversizedPlaceholder(message)) {
      placeholders.push(message)
    }
  }
  for (const message of liveMessages) {
    rememberHeld(message)
    if (isNativeChatOversizedPlaceholder(message)) {
      placeholders.push(message)
    }
  }
  const resolveHeld = (
    message: NativeChatMessage
  ): { id: string; message: NativeChatMessage } | null => {
    if (
      liveIndexById.has(message.id) ||
      baseIds.has(message.id) ||
      placeholders.some((placeholder) =>
        nativeChatRowMatchesOversizedPlaceholder(placeholder, message)
      )
    ) {
      return { id: message.id, message }
    }
    const holder = boundedIds.get(message.id)
    if (
      holder &&
      holder.role === message.role &&
      (holder.transcriptOffset === undefined ||
        message.transcriptOffset === undefined ||
        holder.transcriptOffset === message.transcriptOffset)
    ) {
      return { id: holder.id, message: { ...message, id: holder.id } }
    }
    return null
  }
  let changed = false
  const next = new Map<string, NativeChatMessage>()
  const projectionIds = new Map<string, string>()
  const put = (id: string, message: NativeChatMessage, incoming: boolean): void => {
    const projection = `${message.role}\u0000${nativeChatBoundedMessageId(message)}`
    const previousId = projectionIds.get(projection)
    if (previousId !== undefined && previousId !== id) {
      next.delete(previousId)
      changed = true
    }
    next.set(id, message)
    projectionIds.set(projection, id)
    if (incoming) {
      changed = true
    }
  }
  for (const [id, message] of current) {
    if (resolveHeld(message)) {
      put(id, message, false)
    } else {
      changed = true
    }
  }
  for (const message of incoming) {
    const resolved = resolveHeld(message)
    if (resolved) {
      put(resolved.id, resolved.message, true)
    }
  }
  if (!changed) {
    return current
  }
  return next.size === 0 ? NO_NATIVE_CHAT_ROW_UPDATES : next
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
      : EMPTY_NATIVE_CHAT_MESSAGES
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
