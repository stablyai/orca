import type { OrchestrationDb } from '../../db/orchestration-db'
import { ChatWorkerUsageLimitStalls } from './chat-worker-usage-limit-stall'

export function createUsageLimitStallTestControl(
  database: OrchestrationDb,
  dispatchId: string,
  initialNow: number
) {
  const clock = { now: initialNow }
  const timers: { run: () => unknown; at: number }[] = []
  const deps = {
    getDb: () => database,
    notify: () => {},
    isWaitingForMail: () => false,
    usageLimitStall: {
      arm: (id: string) => stalls.arm(id),
      reported: (id: string, facts: Record<string, unknown> | undefined) =>
        stalls.reported(id, facts),
      release: (id: string) => stalls.release(id),
      retire: (id: string | null) => stalls.retire(id),
      rescanLater: () => stalls.rescanLater(),
      dispose: () => stalls.dispose()
    }
  }
  // A new instance is a restart: no timer outlives it.
  const startStalls = () =>
    new ChatWorkerUsageLimitStalls({
      ...deps,
      now: () => clock.now,
      startedAt: clock.now,
      setTimer: (run, delayMs) => {
        const timer = { run, at: clock.now + delayMs }
        timers.push(timer)
        return { cancel: () => void timers.splice(timers.indexOf(timer), 1) }
      }
    })
  let stalls = startStalls()
  const advanceTo = async (at: number) => {
    clock.now = at
    for (const timer of timers.filter((t) => t.at <= at)) {
      timers.splice(timers.indexOf(timer), 1)
      await timer.run()
    }
  }
  /** Orca quits: its timers go with it. */
  const quit = () => {
    timers.length = 0
  }
  /** `listed: false`: the restart could not list its open Dispatches. */
  const restart = ({ listed = true } = {}) => {
    quit()
    stalls = startStalls()
    if (listed) {
      stalls.arm(dispatchId)
    } else {
      stalls.rescanLater()
    }
  }
  return {
    deps,
    advanceTo,
    quit,
    restart,
    armedStalls: () => stalls.size,
    pendingTimers: () => timers.length
  }
}
