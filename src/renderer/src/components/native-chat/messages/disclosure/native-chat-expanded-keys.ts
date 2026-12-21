/** How many turns or sections a reader can hold open; past it the oldest closes. */
const MAX_EXPANDED_KEYS = 128

/** Remember the reader’s explicit choice over inferred state; when `bounded`, evict the oldest choices down to capacity. */
export function chooseNativeChatExpanded(
  current: ReadonlyMap<string, boolean>,
  key: string,
  open: boolean,
  bounded = true
): ReadonlyMap<string, boolean> {
  if (current.get(key) === open) {
    return current
  }
  const next = new Map(current)
  next.delete(key)
  next.set(key, open)
  // Why: choices kept unbounded while turns opened by default can leave more than one over the cap.
  while (bounded && next.size > MAX_EXPANDED_KEYS) {
    const oldest = next.keys().next().value
    if (oldest === undefined) {
      break
    }
    next.delete(oldest)
  }
  return next
}
