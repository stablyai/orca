import { SERVE_SUPERVISOR_HEARTBEAT_MS } from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import type { ServeBundlePark } from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'

const SERVE_PARK_POLL_MS = 1_000

type ServeChild = { pid: number | null; stop: () => void } | null

type SupervisedParkWatch = {
  /** Between attempts: no server runs, so a pending park is acknowledged at once. True = hold. */
  idle: () => boolean
  /** Runs one attempt; stops its server when the desktop asks to park, and acknowledges after. */
  during: (
    run: () => Promise<number>
  ) => Promise<{ parked: boolean; settled: PromiseSettledResult<number> }>
  close: () => void
}

export function createSupervisedParkWatch(
  park: ServeBundlePark,
  deps: {
    currentChild: () => ServeChild
    setRepeating: (callback: () => void, ms: number) => () => void
    now: () => number
  }
): SupervisedParkWatch {
  const acked = new Set<string>()
  let lastBeat: { pid: number | null | undefined; at: number } = { pid: undefined, at: 0 }
  const beat = (pid: number | null): void => {
    if (pid !== lastBeat.pid || deps.now() - lastBeat.at >= SERVE_SUPERVISOR_HEARTBEAT_MS) {
      park.heartbeat(pid)
      lastBeat = { pid, at: deps.now() }
    }
  }
  const ack = (attemptId: string): void => {
    if (!acked.has(attemptId)) {
      acked.add(attemptId)
      park.ack(attemptId)
    }
  }
  return {
    idle: () => {
      beat(null)
      const pending = park.pendingPark()
      if (pending) {
        ack(pending.attemptId)
      }
      return park.holds()
    },
    during: async (run) => {
      let parking: string | null = null
      let holding = false
      let sawChild = false
      let stoppedPid: number | null = null
      const tick = (): void => {
        const child = deps.currentChild()
        if (child) {
          sawChild = true
        }
        beat(child?.pid ?? null)
        if (parking === null) {
          const pending = park.pendingPark()
          parking = pending && !acked.has(pending.attemptId) ? pending.attemptId : null
        }
        // Why stopsRunningChild(): automatic block-new-only parks prevent new launches while
        // preflight rechecks, without stopping a serve child that already started.
        const stopsChild = park.stopsRunningChild ? park.stopsRunningChild() : park.holds()
        holding = holding || stopsChild
        // Why per pid: a park can land between preflight and spawn, before any child exists.
        if ((parking !== null || holding) && child && child.pid !== stoppedPid) {
          stoppedPid = child.pid
          child.stop()
        }
      }
      const cancel = deps.setRepeating(tick, SERVE_PARK_POLL_MS)
      let settled: PromiseSettledResult<number>
      try {
        settled = { status: 'fulfilled', value: await run() }
      } catch (reason) {
        settled = { status: 'rejected', reason }
      } finally {
        cancel()
      }
      if (parking !== null) {
        ack(parking)
        return { parked: true, settled }
      }
      // A first spawn refused by a hold (including blockNewOnly) must not count against the crash brake;
      // a child that actually ran and exited on its own while blockNewOnly held was not parked.
      const parkedAfterRun = sawChild
        ? park.stopsRunningChild
          ? park.stopsRunningChild()
          : park.holds()
        : park.holds()
      return {
        parked: holding || parkedAfterRun,
        settled
      }
    },
    close: () => park.unregister()
  }
}
