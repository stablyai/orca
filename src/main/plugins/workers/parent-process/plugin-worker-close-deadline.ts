/** Runs `onOverdue` once the time to close is over; arming it again can only shorten that time. */
export function createPluginWorkerCloseDeadline(onOverdue: (graceMs: number) => void) {
  let endsAt = Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    arm(graceMs: number): void {
      const next = performance.now() + graceMs
      if (next < endsAt) {
        endsAt = next
        clearTimeout(timer)
        timer = setTimeout(() => onOverdue(graceMs), graceMs)
      }
    },
    clear: () => clearTimeout(timer)
  }
}
