import type { ServerLayoutFrameTranslator } from './server-layout-frame-ids'
import type { WorkspaceLayoutRecordsFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

// A server pane bound to a terminal the desktop has no handle for waits as starting, but only for a while:
// session.tabs lists a slept or exited terminal without a handle too, and such a pane must not wait forever.

/** How long a bound pane waits for its handle before it is drawn unbound, as it was before the wait. */
export const SERVER_HANDLE_WAIT_MS = 5_000

/** Whether a bound pane without a handle still waits for one; false once that wait ran out. */
export type AwaitsServerHandle = (hostTabId: string, leafId: string) => boolean

export type ServerHandleWaits = {
  /** Tracks one draw of a workspace: ask `awaitsHandle` per waiting pane, then call `end`. */
  begin: (key: string) => { awaitsHandle: AwaitsServerHandle; end: () => void }
  forget: (key: string) => void
  clear: () => void
  /** When the earliest wait still running runs out; null when none is. */
  deadline: () => number | null
}

export function createServerHandleWaits(now: () => number = Date.now): ServerHandleWaits {
  /** Per workspace, when each bound pane without a handle was first drawn waiting for one. */
  const waitingSince = new Map<string, Map<string, number>>()
  return {
    begin: (key) => {
      const before = waitingSince.get(key)
      const waiting = new Map<string, number>()
      const at = now()
      return {
        awaitsHandle: (hostTabId, leafId) => {
          const pane = `${hostTabId}\0${leafId}`
          const since = before?.get(pane) ?? at
          waiting.set(pane, since)
          return at - since < SERVER_HANDLE_WAIT_MS
        },
        end: () => {
          if (waiting.size > 0) {
            waitingSince.set(key, waiting)
          } else {
            waitingSince.delete(key)
          }
        }
      }
    },
    forget: (key) => {
      waitingSince.delete(key)
    },
    clear: () => {
      waitingSince.clear()
    },
    deadline: () => {
      let earliest: number | null = null
      const at = now()
      for (const panes of waitingSince.values()) {
        for (const since of panes.values()) {
          const deadline = since + SERVER_HANDLE_WAIT_MS
          // A wait past its deadline was already drawn unbound; nothing is left to redraw for it.
          if (deadline > at && (earliest === null || deadline < earliest)) {
            earliest = deadline
          }
        }
      }
      return earliest
    }
  }
}

/** Redraws every workspace when the earliest wait runs out; `schedule` again after every draw. */
export function createServerHandleWaitTimer(
  translator: Pick<ServerLayoutFrameTranslator, 'handleWaitDeadline' | 'keys' | 'rebind'>,
  receive: (frame: WorkspaceLayoutRecordsFrame) => void
): { schedule: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (): void => {
    stop()
    const at = translator.handleWaitDeadline()
    if (at === null) {
      return
    }
    timer = setTimeout(
      () => {
        timer = null
        for (const key of translator.keys()) {
          const frame = translator.rebind(key)
          if (frame) {
            receive(frame)
          }
        }
        schedule()
      },
      Math.max(0, at - Date.now())
    )
  }
  return { schedule, stop }
}
