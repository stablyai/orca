import { AWAKE_CLOCK_HEARTBEAT_MS, AWAKE_CLOCK_SLEEP_GAP_MS } from './awake-clock'
import { systemPowerGeneration } from './system-power-lifecycle'

/** Taken when a timer is armed; read when it fires, it tells whether the host slept meanwhile. */
export type HostSleepMark = { dueAt: number; power: number; sleeps: number }

let holds = 0
let sleeps = 0
let tick: ReturnType<typeof setTimeout> | null = null

// Timers never fire during sleep, so a tick far past its due time saw one, whatever the OS clock
// counts; this covers sleeps a power event never announced (orcad) and on-time deadline timers.
function schedule(): void {
  const dueAt = Date.now() + AWAKE_CLOCK_HEARTBEAT_MS
  tick = setTimeout(() => {
    if (Date.now() - dueAt > AWAKE_CLOCK_SLEEP_GAP_MS) {
      sleeps += 1
    }
    schedule()
  }, AWAKE_CLOCK_HEARTBEAT_MS)
  tick.unref?.()
}

/** Samples for sleep while held; the last release stops the one shared tick at once. */
export function holdHostSleepWatch(): () => void {
  holds += 1
  if (holds === 1) {
    schedule()
  }
  let held = true
  return () => {
    if (!held) {
      return
    }
    held = false
    holds -= 1
    if (holds === 0 && tick) {
      clearTimeout(tick)
      tick = null
    }
  }
}

export function markHostSleep(delayMs: number, now: number = Date.now()): HostSleepMark {
  return { dueAt: now + Math.max(0, delayMs), power: systemPowerGeneration(), sleeps }
}

/** Why: sleep is not silence. A timer firing a sleep gap late, a held tick that did, or a suspend
 *  or resume event since the mark means the process did not run for part of the stretch. */
export function hostSleptSince(mark: HostSleepMark, now: number = Date.now()): boolean {
  return (
    now - mark.dueAt > AWAKE_CLOCK_SLEEP_GAP_MS ||
    systemPowerGeneration() !== mark.power ||
    sleeps !== mark.sleeps
  )
}
