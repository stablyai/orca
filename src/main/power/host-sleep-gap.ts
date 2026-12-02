import { AWAKE_CLOCK_HEARTBEAT_MS, AWAKE_CLOCK_SLEEP_GAP_MS } from './awake-clock'
import {
  finishSystemSleepSample,
  hasOpenSystemSleepSample,
  systemPowerGeneration,
  systemSleepMs
} from './system-power-lifecycle'

let holds = 0
let inferredSleepMs = 0
let tick: ReturnType<typeof setTimeout> | null = null
let heartbeat: { dueAt: number; sleepMs: number } | undefined
let running: { since: number; power: number } | undefined

function sampleSleepGap(now: number): void {
  if (heartbeat && now - heartbeat.dueAt > AWAKE_CLOCK_SLEEP_GAP_MS) {
    const announcedSleep = systemSleepMs(now) - heartbeat.sleepMs
    inferredSleepMs += Math.max(0, now - heartbeat.dueAt - announcedSleep)
    heartbeat = undefined
    running = undefined
  }
}

function observeHeartbeat(now: number): void {
  sampleSleepGap(now)
  if (!hasOpenSystemSleepSample()) {
    running = undefined
    return
  }
  const power = systemPowerGeneration()
  if (running?.power !== power) {
    running = { since: now, power }
  } else if (now - running.since >= 2 * 60_000) {
    // Sustained heartbeats outlast a dark wake even if the native resume event was lost.
    finishSystemSleepSample(running.since)
  }
}

// Timers never fire during sleep, so a tick far past its due time saw one, whatever the OS clock
// counts; this covers sleeps a power event never announced (orcad) and on-time deadline timers.
function schedule(): void {
  const now = Date.now()
  heartbeat = {
    dueAt: now + AWAKE_CLOCK_HEARTBEAT_MS,
    sleepMs: systemSleepMs(now)
  }
  tick = setTimeout(() => {
    observeHeartbeat(Date.now())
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
      sampleSleepGap(Date.now())
      clearTimeout(tick)
      tick = null
      heartbeat = undefined
      running = undefined
    }
  }
}

/** An anchored clock that excludes announced sleep and overdue heartbeat gaps. */
export function quietToolAwakeNow(now: number): number {
  // The deadline can run before the overdue heartbeat on wake.
  sampleSleepGap(now)
  return now - systemSleepMs(now) - inferredSleepMs
}
