import { MOTION_ROLES } from '../motion/motion-roles'

const { spinnerDelayMs, spinnerFadeMs } = MOTION_ROLES.contentSwap
// Views that follow each other this closely draw one wait: one commit, or the few it takes to settle.
const HANDOFF_MS = 100

type SpinnerWait = {
  since: number
  /** Its spinner is on screen. */
  spinning: boolean
}

let last: SpinnerWait & { endedAt: number } = { since: 0, spinning: false, endedAt: -Infinity }

/** A waiting view that takes over from another keeps its clock and its spinner, so one wait reads as one. */
export function startSpinnerWait(): SpinnerWait & { delayMs: number } {
  const now = Date.now()
  if (now - last.endedAt >= HANDOFF_MS) {
    return { since: now, spinning: false, delayMs: spinnerDelayMs }
  }
  const { since, spinning } = last
  // What took over may be about to answer too: no spinner just to blink.
  const delayMs = Math.max(since + spinnerDelayMs - now, spinnerFadeMs)
  return { since, spinning, delayMs }
}

export function endSpinnerWait({ since, spinning }: SpinnerWait): void {
  last = { since, spinning, endedAt: Date.now() }
}

/** Whether a waiting view that outlasted the spinner's delay just left. */
export function longWaitJustEnded(): boolean {
  return Date.now() - last.endedAt < HANDOFF_MS && last.endedAt - last.since >= spinnerDelayMs
}
