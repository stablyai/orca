/** The add a folder confirmation holds, so closing the add dialog does not cancel it. */
export type PausedAddRef = { current: { gen: number } | null }

/** Holds `gen` as the paused add; the returned check fails once a newer add starts. */
export function holdPausedAdd(
  paused: PausedAddRef,
  genRef: { current: number },
  gen: number
): () => boolean {
  const held = { gen }
  paused.current = held
  return () => paused.current === held && held.gen === genRef.current
}

/**
 * Advances the flow's generation on reset. Closing the add dialog resets its flows, which is not
 * a newer add, so a paused add that was current stays current.
 */
export function resetKeepingPausedAdd(paused: PausedAddRef, genRef: { current: number }): void {
  const previous = genRef.current++
  if (paused.current?.gen === previous) {
    paused.current.gen = genRef.current
  }
}
