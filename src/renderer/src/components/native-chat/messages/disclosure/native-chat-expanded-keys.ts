/** How many open choices are remembered; past it the oldest is dropped and that turn goes back to its default. */
const MAX_EXPANDED_KEYS = 128

/** Remembers the reader's choice for `key`. Only open choices count toward the limit, so a closed turn stays closed. */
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
  if (open) {
    const openKeys = [...next].filter(([, isOpen]) => isOpen).map(([openKey]) => openKey)
    if (openKeys.length > MAX_EXPANDED_KEYS) {
      next.delete(openKeys[0])
    }
  }
  return next
}
