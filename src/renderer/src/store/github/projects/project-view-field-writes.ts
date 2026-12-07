export type ProjectViewFieldWriteTracker = ReturnType<typeof createProjectViewFieldWriteTracker>

/** Per-cache-key field writes, so a background table read can see one that overlaps it. */
export function createProjectViewFieldWriteTracker() {
  const generationByCache = new Map<string, number>()
  const pendingByCache = new Map<string, Set<Promise<unknown>>>()
  return {
    note(cacheKey: string): void {
      generationByCache.set(cacheKey, (generationByCache.get(cacheKey) ?? 0) + 1)
    },
    generation(cacheKey: string): number {
      return generationByCache.get(cacheKey) ?? 0
    },
    hasPending(cacheKey: string): boolean {
      return (pendingByCache.get(cacheKey)?.size ?? 0) > 0
    },
    track(cacheKey: string, request: Promise<unknown>): void {
      const pending = pendingByCache.get(cacheKey) ?? new Set()
      pending.add(request)
      pendingByCache.set(cacheKey, pending)
      const done = (): void => {
        pending.delete(request)
        if (pending.size === 0) {
          pendingByCache.delete(cacheKey)
        }
      }
      void request.then(done, done)
    },
    async whenSettled(cacheKey: string): Promise<void> {
      const pending = [...(pendingByCache.get(cacheKey) ?? [])]
      for (const request of pending) {
        await request
      }
    }
  }
}

/** A manual refresh still applies. An automatic read waits when a field write overlaps the provider call. */
export function backgroundProjectSnapshotDeferred(input: {
  background: boolean
  generationAtStart: number
  generationNow: number
  pending: boolean
  /** The write was already in flight, so its generation is included in `generationAtStart`. */
  pendingAtStart: boolean
}): boolean {
  return (
    input.background &&
    (input.pending || input.pendingAtStart || input.generationNow !== input.generationAtStart)
  )
}
