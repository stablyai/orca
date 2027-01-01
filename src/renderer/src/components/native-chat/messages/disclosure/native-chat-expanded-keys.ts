/** How many turns a reader can hold fully or partly open before the oldest closes. */
const MAX_EXPANDED_KEYS = 128

export type NativeChatExpandedTurns = ReadonlyMap<string, 'all' | ReadonlySet<string>>

export type NativeChatFoldTarget = {
  id: string
  /** All section heads in this turn, shared by its markers. */
  turnHeads: readonly string[]
}

export function toggleNativeChatExpandedKey(
  current: NativeChatExpandedTurns,
  key: string,
  section?: NativeChatFoldTarget
): NativeChatExpandedTurns {
  const previous = current.get(key)
  const next = new Map(current)
  next.delete(key)
  if (section) {
    const open = new Set(previous === 'all' ? section.turnHeads : previous)
    if (!open.delete(section.id)) {
      open.add(section.id)
    }
    if (open.size > 0) {
      next.set(key, section.turnHeads.every((id) => open.has(id)) ? 'all' : open)
    }
  } else if (previous !== 'all') {
    next.set(key, 'all')
  }
  if (next.size > MAX_EXPANDED_KEYS) {
    next.delete(next.keys().next().value!)
  }
  return next
}
