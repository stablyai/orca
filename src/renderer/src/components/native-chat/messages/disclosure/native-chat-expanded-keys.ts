const MAX_EXPANDED_KEYS = 128

/** Remember the reader’s explicit choice over inferred state, evicting the oldest choice at capacity. */
export function chooseNativeChatExpanded(
  current: ReadonlyMap<string, boolean>,
  key: string,
  open: boolean
): ReadonlyMap<string, boolean> {
  if (current.get(key) === open) {
    return current
  }
  const next = new Map(current)
  next.delete(key)
  next.set(key, open)
  if (next.size > MAX_EXPANDED_KEYS) {
    const oldest = next.keys().next().value
    if (oldest !== undefined) {
      next.delete(oldest)
    }
  }
  return next
}
