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
export function readStoredNativeChatReplyTargets(max: number): {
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
  // One per chat, the current format last so it wins; only the newest `max`, as a save keeps.
  const entries = new Map([...decode(legacy, true), ...decode(read(STORAGE_KEY), false)])
  return { entries: [...entries].slice(-max), legacyFound: legacy !== null }
}

/** Writes this window's replies over what storage holds now, so replies another window saved stay:
 *  each `changed` chat goes in from `targets` as the newest, or is dropped when `targets` has none,
 *  and each `fill` chat goes in only where storage has none, as the oldest; the newest `max` are kept.
 *  With `dropLegacy`, removes the old key only once that write succeeds. Whether everything asked for
 *  was done, so a failed move is tried again on the next save. */
export function writeStoredNativeChatReplyTargets(
  targets: ReadonlyMap<string, NativeChatReplyTarget>,
  scopes: { changed: readonly string[]; fill: readonly string[] },
  max: number,
  dropLegacy: boolean
): boolean {
  const entries = (keys: readonly string[]): [string, NativeChatReplyTarget][] =>
    keys.flatMap((key) => {
      const target = targets.get(key)
      return target ? [[key, target]] : []
    })
  try {
    const stored = new Map(decode(read(STORAGE_KEY), false))
    // The old record already gone: another window moved it, so a chat missing now was sent or cancelled.
    const fill = dropLegacy && read(LEGACY_STORAGE_KEY) === null ? [] : scopes.fill
    const merged = new Map([...entries(fill).filter(([key]) => !stored.has(key)), ...stored])
    for (const scopeKey of scopes.changed) {
      merged.delete(scopeKey)
    }
    for (const [scopeKey, target] of entries(scopes.changed)) {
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

/** Whether storage holds a reply for this chat now; false when it can't be read. */
export function isNativeChatReplyStored(scopeKey: string): boolean {
  return readCurrentStoredNativeChatReplyTargets()?.has(scopeKey) ?? false
}

type StoredEntries = readonly (readonly [string, NativeChatReplyTarget])[]

/** The chats a save in another window changed (`before` to `after`), each with the reply storage
 *  holds for it now (undefined when none), kept only where `current` still holds what that save
 *  replaced: a later choice made here, or a chat that save did not touch, is left alone. The event
 *  may be older than a send or cancel made since, so what it wrote is taken only while storage still
 *  holds it; `stored` null (unreadable) falls back to `after`. */
export function adoptableNativeChatReplyChanges(
  before: StoredEntries,
  after: StoredEntries,
  current: ReadonlyMap<string, NativeChatReplyTarget>,
  stored: ReadonlyMap<string, NativeChatReplyTarget> | null
): [string, NativeChatReplyTarget | undefined][] {
  const was = new Map(before)
  const written = new Map(after)
  const now = stored ?? written
  return [...new Set([...was.keys(), ...written.keys()])].flatMap((key) =>
    sameReply(was.get(key), written.get(key)) ||
    !sameReply(current.get(key), was.get(key)) ||
    sameReply(current.get(key), now.get(key))
      ? []
      : [[key, now.get(key)]]
  )
}

/** The replies storage holds now under the current key; null when it can't be read. */
export function readCurrentStoredNativeChatReplyTargets(): Map<
  string,
  NativeChatReplyTarget
> | null {
  try {
    return new Map(decode(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null, false))
  } catch {
    return null
  }
}

const sameReply = (a?: NativeChatReplyTarget, b?: NativeChatReplyTarget): boolean =>
  a?.id === b?.id && a?.messageId === b?.messageId

/** Calls `adopt` with the saved replies before and after each save another window makes, as that
 *  window wrote them; returns the unsubscribe. Storage fires this only in the other windows, and may
 *  deliver it after this window has saved since, so the pair says what that save changed, not what
 *  storage holds now. `before` is null when that window cleared all of storage. */
export function subscribeToStoredNativeChatReplyTargets(
  adopt: (
    before: [string, NativeChatReplyTarget][] | null,
    after: [string, NativeChatReplyTarget][]
  ) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY) {
      adopt(decode(event.oldValue, false), decode(event.newValue, false))
    } else if (event.key === null) {
      adopt(null, [])
    }
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
