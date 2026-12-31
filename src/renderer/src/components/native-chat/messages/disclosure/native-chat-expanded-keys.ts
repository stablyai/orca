/** How many turns or sections a reader can hold open; past it the oldest closes. */
const MAX_EXPANDED_KEYS = 128

export type NativeChatExpandedKeyAlias = {
  readonly from: string
  readonly to: string
}

export type NativeChatExpandedKeyAliases =
  | readonly NativeChatExpandedKeyAlias[]
  | (() => readonly NativeChatExpandedKeyAlias[] | undefined)

/** Replaces reanchored partial-turn keys with their resolved keys, preserving unrelated keys. */
export function reconcileNativeChatExpandedKeys(
  current: ReadonlySet<string>,
  aliases?: readonly NativeChatExpandedKeyAlias[]
): ReadonlySet<string> {
  if (!aliases?.length) {
    return current
  }
  let next: Set<string> | undefined
  for (const { from, to } of aliases) {
    if (from !== to && current.has(from)) {
      next ??= new Set(current)
      next.delete(from)
      next.add(to)
    }
  }
  return next ?? current
}

/** Opens or closes `key`, dropping the oldest open one when the set is full. */
export function toggleNativeChatExpandedKey(
  current: ReadonlySet<string>,
  key: string,
  aliases?: readonly NativeChatExpandedKeyAlias[]
): ReadonlySet<string> {
  const base = reconcileNativeChatExpandedKeys(current, aliases)
  const target = aliases?.find(({ from }) => from === key)?.to ?? key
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
