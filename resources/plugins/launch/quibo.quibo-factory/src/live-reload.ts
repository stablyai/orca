const REVISION_MS = 1000

/** Reloads when the worker's NOTIFY revision moves, and every `fallbackMs` without one. */
export function startLiveReload(
  reload: () => Promise<void>,
  revision: () => Promise<number>,
  fallbackMs: number
): void {
  let seen: number | null = null
  let waited = 0
  let busy = false

  async function tick(): Promise<void> {
    waited += REVISION_MS
    if (busy) {
      return
    }
    busy = true
    try {
      // A silent worker must not stop the fallback.
      const next = await revision().catch(() => seen)
      const changed = seen !== null && next !== seen
      seen = next
      if (changed || waited >= fallbackMs) {
        waited = 0
        await reload()
      }
    } finally {
      busy = false
    }
  }

  setInterval(() => void tick(), REVISION_MS)
}
