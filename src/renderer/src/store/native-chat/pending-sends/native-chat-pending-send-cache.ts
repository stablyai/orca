import { setBoundedScopeCacheEntry } from '#shared/native-chat/input/composer/native-chat-scope-cache'
import {
  NATIVE_CHAT_PENDING_SEND_LIMIT,
  type NativeChatPendingSend
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import {
  assignNativeChatPendingOccurrence,
  nativeChatPendingContentKey
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'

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

function isUnsent(entry: NativeChatPendingSend): boolean {
  return Boolean(
    entry.delivery || entry.recovery || entry.unanswered || entry.writeUnconfirmedAt !== undefined
  )
}

function hasSameContent(a: NativeChatPendingSend, b: NativeChatPendingSend): boolean {
  return (
    a.text === b.text && JSON.stringify(a.imagePaths ?? []) === JSON.stringify(b.imagePaths ?? [])
  )
}

export function writePendingSendCache(
  scope: NativeChatPendingSendScope,
  pending: NativeChatPendingSend[]
): void {
  // An unsent message is the only copy of that text: it never counts, and outside sends go first.
  let excess = pending.filter((entry) => !isUnsent(entry)).length - NATIVE_CHAT_PENDING_SEND_LIMIT
  const next = pending
    .filter((entry) => !(entry.outsideChat && excess > 0 && excess--))
    .filter((entry) => isUnsent(entry) || excess-- <= 0)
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
  // Only a definite failure is kept: an uncertain one could be refused later and renumber newer sends.
  const existing = readPendingSendCache(scope).flatMap((candidate) =>
    !candidate.delivery || nativeChatPendingContentKey(candidate) !== contentKey
      ? [candidate]
      : candidate.delivery === 'rejected' && !hasSameContent(candidate, entry)
        ? [{ ...candidate, superseded: true as const }]
        : []
  )
  const next = assignNativeChatPendingOccurrence(
    existing.filter((candidate) => !candidate.superseded),
    entry
  )
  // Numbered here, or a failed copy still listed would make this one wait for a second row.
  writePendingSendCache(scope, [...existing, { matchingOccurrence: 1, ...next }])
}

export function nextNativeChatPendingSendId(now = Date.now()): string {
  pendingSendCounter += 1
  return `${now}-${pendingSendCounter}`
}
