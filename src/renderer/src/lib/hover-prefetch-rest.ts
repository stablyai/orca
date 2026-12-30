/** How long a pointer stays before a card starts loading, where passing pointers are common or a
 *  fetch has a cost: long enough to skip links and rows it only crosses. */
export const HOVER_PREFETCH_REST_MS = 100

/** Runs `start` once the pointer has stayed; the returned cancel stops it before then. */
export function afterHoverRest(start: () => void): () => void {
  const timer = setTimeout(start, HOVER_PREFETCH_REST_MS)
  return () => clearTimeout(timer)
}
