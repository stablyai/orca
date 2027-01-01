import { createListenerSet } from '#shared/collections/listener-set'

type SocketDeadlineClockReading = { wallMs: number; monotonicMs: number }

let outsideForegroundSince: SocketDeadlineClockReading | null = null
let inBackground = false
let wasBackgrounded = false
let lastBackgroundResumeAt: number | null = null
let completedSleepGapMs = 0
let outsideForegroundMs = 0
let foregroundGeneration = 0
let resumedAtMonotonicMs: number | null = null
const backgroundListeners = createListenerSet()

function readSocketDeadlineClock(): SocketDeadlineClockReading {
  return { wallMs: Date.now(), monotonicMs: performance.now() }
}

function sleepGapMs(start: SocketDeadlineClockReading, end: SocketDeadlineClockReading): number {
  return Math.max(0, end.wallMs - start.wallMs - (end.monotonicMs - start.monotonicMs))
}

function totalSleepGapMs(now: SocketDeadlineClockReading): number {
  return (
    completedSleepGapMs + (outsideForegroundSince ? sleepGapMs(outsideForegroundSince, now) : 0)
  )
}

export function recordSocketDeadlineAppState(state: string | null | undefined): void {
  const prevInBackground = inBackground
  if (state === 'background') {
    inBackground = true
    wasBackgrounded = true
  } else if (state === 'inactive') {
    // Keep background true across iOS's background -> inactive -> active resume until active records resume and nudges reconnects.
    inBackground = wasBackgrounded
  } else {
    inBackground = false
  }
  if (state === 'background' || state === 'inactive') {
    outsideForegroundSince ??= readSocketDeadlineClock()
  } else if (state === 'active') {
    if (outsideForegroundSince) {
      const now = readSocketDeadlineClock()
      completedSleepGapMs += sleepGapMs(outsideForegroundSince, now)
      foregroundGeneration++
      outsideForegroundMs += now.monotonicMs - outsideForegroundSince.monotonicMs
      outsideForegroundSince = null
    }
    if (wasBackgrounded) {
      wasBackgrounded = false
      lastBackgroundResumeAt = Date.now()
      resumedAtMonotonicMs = performance.now()
      backgroundListeners.notify()
      return
    }
  }
  if (inBackground !== prevInBackground) {
    backgroundListeners.notify()
  }
}

export function isAppOutsideForeground(): boolean {
  return outsideForegroundSince !== null
}

export function isAppInBackground(): boolean {
  return inBackground
}

export function getLastBackgroundResumeAt(): number | null {
  return lastBackgroundResumeAt
}

export const subscribeAppBackgroundState = backgroundListeners.subscribe

export function startSocketDeadlineClock(): () => number {
  const armed = readSocketDeadlineClock()
  const armedSleepGapMs = totalSleepGapMs(armed)
  return () => {
    const now = readSocketDeadlineClock()
    const monotonicElapsedMs = now.monotonicMs - armed.monotonicMs
    // Only background segments can supplement native clocks that pause during device sleep.
    return monotonicElapsedMs + Math.max(0, totalSleepGapMs(now) - armedSleepGapMs)
  }
}

export function timeSinceBackgroundResumeMs(): number | null {
  return resumedAtMonotonicMs === null ? null : performance.now() - resumedAtMonotonicMs
}

function foregroundNow(): number {
  return (outsideForegroundSince?.monotonicMs ?? performance.now()) - outsideForegroundMs
}

// An interrupted exchange gives only a lower bound. Never count time asleep as network delay.
export function startForegroundRoundTrip(): () => { ms: number; clean: boolean } {
  const start = foregroundNow()
  const generation = isAppOutsideForeground() ? null : foregroundGeneration
  return () => ({
    ms: foregroundNow() - start,
    clean: generation === foregroundGeneration && !isAppOutsideForeground()
  })
}
