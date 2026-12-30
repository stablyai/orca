/** Keep a still until enough visible players leave. A queued row can leave before it ever plays. */
export function createPlaybackBudget(limit: number) {
  let available = limit
  const waiting = new Set<{ pixels: number; play: () => void }>()
  function admit() {
    for (const row of waiting) {
      if (row.pixels <= available) {
        waiting.delete(row)
        available -= row.pixels
        row.play()
      }
    }
  }
  return (pixels: number, play: () => void) => {
    if (pixels > limit || pixels <= 0) {
      return
    }
    const row = { pixels, play }
    if (pixels <= available) {
      available -= pixels
      play()
    } else {
      waiting.add(row)
    }
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      if (!waiting.delete(row)) {
        available += pixels
        admit()
      }
    }
  }
}
