/** How many turns or sections a reader can hold open; past it the oldest closes. */
const MAX_EXPANDED_KEYS = 128

export type NativeChatExpandedKeyAlias = {
  readonly from: string
  readonly to: string
}

/** Replaces an old partial-turn key with its resolved key, preserving every unrelated key. */
export function reconcileNativeChatExpandedKey(
  current: ReadonlySet<string>,
  from: string,
  to: string
): ReadonlySet<string> {
  if (from === to || !current.has(from)) {
    return current
  }
  const next = new Set(current)
  next.delete(from)
  next.add(to)
  return next
}

/** Opens or closes `key`, dropping the oldest open one when the set is full. */
export function toggleNativeChatExpandedKey(
  current: ReadonlySet<string>,
  key: string,
  alias?: NativeChatExpandedKeyAlias
): ReadonlySet<string> {
  const base = alias ? reconcileNativeChatExpandedKey(current, alias.from, alias.to) : current
  const target = alias && key === alias.from ? alias.to : key
  const next = new Set(base)
  if (next.has(target)) {
    next.delete(target)
  } else {
    if (next.size >= MAX_EXPANDED_KEYS) {
      const oldest = next.values().next().value
      if (oldest) {
        next.delete(oldest)
      }
    }
    next.add(target)
  }
  return next
}
