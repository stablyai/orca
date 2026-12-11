const listeners = new Set<() => void>()

/** Runs after each periodic host memory sample, so memory policy shares that tick instead of adding a timer. */
export function onHostMemorySample(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyHostMemorySample(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // One listener's failure must not cost the sampler or the other listeners.
    }
  }
}
