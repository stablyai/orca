// Where selected replies persist across reloads, and how replies saved by earlier builds load.

import { NATIVE_CHAT_REPLY_EXCERPT_MAX } from './native-chat-reply-quote'
import type { NativeChatReplyTarget } from './native-chat-reply-target'

/** v2 names a message only for a Reply the user picked; a quote rebuilt from sent text names none. */
const STORAGE_KEY = 'orca.nativeChat.replyTargets.v2'
/** Builds that linked a restored reply saved it under v1 with the message it was matched to, or an
 *  ambiguity marker, indistinguishable from a picked Reply. Its replies load as quotes only. */
const LEGACY_STORAGE_KEY = 'orca.nativeChat.replyTargets.v1'
/** Records of which message each sent reply answered, from those same builds. */
const RETIRED_STORAGE_KEYS = ['orca.nativeChat.replySources.v1', 'orca.nativeChat.replySources.v2']

function isTarget(value: unknown): value is NativeChatReplyTarget {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'messageId' in value &&
    typeof value.messageId === 'string' &&
    'author' in value &&
    (value.author === 'agent' || value.author === 'user') &&
    'excerpt' in value &&
    typeof value.excerpt === 'string'
  )
}

/** Unreadable or blocked storage only costs the remembered strip, never the draft. */
function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

/** `quoteOnly`: entries from a build whose saved ids can't be trusted keep their quote, no message. */
function decode(raw: string | null, quoteOnly: boolean): [string, NativeChatReplyTarget][] {
  let entries: unknown
  try {
    entries = raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
  if (!Array.isArray(entries)) {
    return []
  }
  const decoded: [string, NativeChatReplyTarget][] = []
  for (const entry of entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !isTarget(entry[1])) {
      continue
    }
    const [scopeKey, target] = entry
    decoded.push([
      scopeKey,
      {
        ...target,
        ...(quoteOnly ? { messageId: '' } : {}),
        // By characters, as excerpts are cut, so a reload never splits one.
        excerpt: Array.from(target.excerpt).slice(0, NATIVE_CHAT_REPLY_EXCERPT_MAX).join('')
      }
    ])
  }
  return decoded
}

/** Saved replies, oldest format first so the current one wins for a chat saved in both. Each key is
 *  read on its own, so an unreadable one never keeps the other's replies from loading.
 *  `legacyFound`: old-format replies are still stored and should move to the current key. */
export function readStoredNativeChatReplyTargets(): {
  entries: [string, NativeChatReplyTarget][]
  legacyFound: boolean
} {
  try {
    for (const key of RETIRED_STORAGE_KEYS) {
      globalThis.localStorage?.removeItem(key)
    }
  } catch {
    // Blocked storage: nothing to clean up this session.
  }
  const legacy = read(LEGACY_STORAGE_KEY)
  return {
    entries: [...decode(legacy, true), ...decode(read(STORAGE_KEY), false)],
    legacyFound: legacy !== null
  }
}

/** Writes this window's changes over what storage holds now, so replies another window saved stay:
 *  `set` puts a chat's reply in as the newest, `remove` drops one; the newest `max` are kept. With
 *  `dropLegacy`, removes the old key only once that write succeeds. Whether everything asked for was
 *  done, so a failed move is tried again on the next save. */
export function writeStoredNativeChatReplyTargets(
  change: {
    set: readonly (readonly [string, NativeChatReplyTarget])[]
    remove: readonly string[]
  },
  max: number,
  dropLegacy: boolean
): boolean {
  try {
    const merged = new Map(decode(read(STORAGE_KEY), false))
    for (const scopeKey of change.remove) {
      merged.delete(scopeKey)
    }
    for (const [scopeKey, target] of change.set) {
      merged.delete(scopeKey)
      merged.set(scopeKey, target)
    }
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...merged].slice(-max)))
    if (dropLegacy) {
      globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY)
    }
    return true
  } catch {
    return false
  }
}

/** Calls `adopt` with every saved reply whenever another window saves; returns the unsubscribe.
 *  Storage fires this only in the other windows, never in the one that wrote. */
export function subscribeToStoredNativeChatReplyTargets(
  adopt: (entries: [string, NativeChatReplyTarget][]) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const onStorage = (event: StorageEvent): void => {
    // A null key means that window cleared all of storage.
    if (event.key === STORAGE_KEY || event.key === null) {
      adopt(decode(event.key === null ? null : event.newValue, false))
    }
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
