const PACER_YIELD_MS = 25
const JITTER_MIN_DELAY_MS = 10_000
const MAX_TIMEOUT_MS = 2_147_483_647

export function computeSuspendTimerDelayMs(
  currentDelayMs: number,
  delayOverrideMs?: number
): number {
  let baseDelay = delayOverrideMs ?? currentDelayMs
  if (delayOverrideMs === undefined && baseDelay >= JITTER_MIN_DELAY_MS) {
    // Spread simultaneous idle expirations across ±15% of the interval.
    baseDelay = Math.round(baseDelay * (0.85 + Math.random() * 0.3))
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, baseDelay))
}

export type PacedSuspendTarget = {
  runPacedSuspend(): void
}

// Pace timer-driven suspends across sessions so bulk restores or sleep wake never stall the event loop.
const pacerQueue: PacedSuspendTarget[] = []
const pacerQueued = new Set<PacedSuspendTarget>()
let pacerTimer: ReturnType<typeof setTimeout> | null = null
let lastPacedAt = Number.NEGATIVE_INFINITY

function scheduleDrain(delayMs: number): void {
  if (pacerTimer !== null) {
    return
  }
  pacerTimer = setTimeout(
    () => {
      pacerTimer = null
      const next = pacerQueue.shift()
      if (next) {
        pacerQueued.delete(next)
        lastPacedAt = Date.now()
        next.runPacedSuspend()
      }
      if (pacerQueue.length > 0) {
        scheduleDrain(PACER_YIELD_MS)
      }
    },
    Math.max(1, delayMs)
  )
  pacerTimer.unref?.()
}

export function enqueuePacedSuspend(target: PacedSuspendTarget): void {
  if (pacerQueued.has(target)) {
    return
  }
  const now = Date.now()
  const sinceLast = now - lastPacedAt
  // Run immediately when uncontended (or if the clock stepped backward); only arm a timer when pacing siblings.
  if (
    pacerQueue.length === 0 &&
    pacerTimer === null &&
    (sinceLast >= PACER_YIELD_MS || sinceLast < 0)
  ) {
    lastPacedAt = now
    target.runPacedSuspend()
    return
  }
  pacerQueued.add(target)
  pacerQueue.push(target)
  const waitMs =
    sinceLast >= 0 && sinceLast < PACER_YIELD_MS ? PACER_YIELD_MS - sinceLast : PACER_YIELD_MS
  scheduleDrain(waitMs)
}

export function dequeuePacedSuspend(target: PacedSuspendTarget): void {
  if (!pacerQueued.delete(target)) {
    return
  }
  const idx = pacerQueue.indexOf(target)
  if (idx !== -1) {
    pacerQueue.splice(idx, 1)
  }
}
