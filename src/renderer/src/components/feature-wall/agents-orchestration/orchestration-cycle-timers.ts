/** The timers and animation frames of one running cycle; after `stop` none of them fires. */
export function createCycleTimers() {
  let cancelled = false
  const timeouts: number[] = []
  const frames = new Set<number>()
  return {
    later(fn: () => void, ms: number): void {
      timeouts.push(window.setTimeout(() => !cancelled && fn(), ms))
    },
    nextFrame(fn: () => void): void {
      const frameId = requestAnimationFrame(() => {
        frames.delete(frameId)
        if (!cancelled) {
          fn()
        }
      })
      frames.add(frameId)
    },
    stop(): void {
      cancelled = true
      timeouts.forEach((id) => window.clearTimeout(id))
      frames.forEach((id) => cancelAnimationFrame(id))
      frames.clear()
    }
  }
}
