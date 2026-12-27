import { setBoundedScopeCacheEntry } from '../../../../../shared/native-chat/input/composer/native-chat-scope-cache'
import {
  NATIVE_CHAT_PENDING_SEND_LIMIT,
  type NativeChatPendingSend
} from '../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import {
  assignNativeChatPendingOccurrence,
  nativeChatPendingContentKey
} from '../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'

export type NativeChatPendingSendScope = {
  paneKey: string
  agent: string
}

const NO_PENDING_SENDS: NativeChatPendingSend[] = []
const pendingSendCache = new Map<string, NativeChatPendingSend[]>()
const listeners = new Set<() => void>()
let pendingSendCounter = 0

function pendingSendScopeKey(scope: NativeChatPendingSendScope): string {
  return `${scope.paneKey}\0${scope.agent}`
}

export function subscribePendingSendCache(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The same array until this scope is written again. */
export function readPendingSendCache(scope: NativeChatPendingSendScope): NativeChatPendingSend[] {
  return pendingSendCache.get(pendingSendScopeKey(scope)) ?? NO_PENDING_SENDS
}

export function writePendingSendCache(
  scope: NativeChatPendingSendScope,
  pending: NativeChatPendingSend[]
): void {
  // An unanswered composer send is the only copy of that text, so outside sends are dropped first.
  let excess = pending.length - NATIVE_CHAT_PENDING_SEND_LIMIT
  const next = pending
    .filter((entry) => !(entry.outsideChat && excess-- > 0))
    .slice(-NATIVE_CHAT_PENDING_SEND_LIMIT)
  const key = pendingSendScopeKey(scope)
  if (next.length === 0) {
    pendingSendCache.delete(key)
  } else {
    // Bound abandoned-send scope keys too; crash/early close can bypass normal empty-drain cleanup.
    setBoundedScopeCacheEntry(pendingSendCache, key, next)
  }
  for (const listener of listeners) {
    listener()
  }
}

export function appendPendingSendCache(
  scope: NativeChatPendingSendScope,
  entry: NativeChatPendingSend
): void {
  const contentKey = nativeChatPendingContentKey(entry)
  // Why: a resend replaces its failed copy; kept, that copy would claim the resend's row and pin it.
  const existing = readPendingSendCache(scope).filter(
    (candidate) => !candidate.delivery || nativeChatPendingContentKey(candidate) !== contentKey
  )
  const next = assignNativeChatPendingOccurrence(existing, entry)
  writePendingSendCache(scope, [...existing, next])
}

export function nextNativeChatPendingSendId(now = Date.now()): string {
  pendingSendCounter += 1
  return `${now}-${pendingSendCounter}`
}
