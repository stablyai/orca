import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { ServerLayoutFrameTranslator } from './server-layout-frame-ids'
import { onMirroredTerminalHandlesChanged } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-handle-index'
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {
      begin: () => ({ awaitsHandle: () => false, end: () => {} }),
      forget: () => {},
      clear: () => {},
      deadline: () => null
    }
  }
  /** Per workspace, when each bound pane without a handle was first drawn waiting, and whether its last draw was past the wait. */
  const waitingSince = new Map<string, Map<string, { since: number; drawnExpired: boolean }>>()
  return {
    begin: (key) => {
      const before = waitingSince.get(key)
      const waiting = new Map<string, { since: number; drawnExpired: boolean }>()
      const at = now()
      return {
        awaitsHandle: (hostTabId, leafId) => {
          const pane = `${hostTabId}\0${leafId}`
          const since = before?.get(pane)?.since ?? at
          const drawnExpired = at - since >= SERVER_HANDLE_WAIT_MS
          waiting.set(pane, { since, drawnExpired })
          return !drawnExpired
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
      for (const panes of waitingSince.values()) {
        for (const { since, drawnExpired } of panes.values()) {
          const deadline = since + SERVER_HANDLE_WAIT_MS
          // Why by draw, not clock: a wait that ran out before anything redrew it still shows starting.
          if (!drawnExpired && (earliest === null || deadline < earliest)) {
            earliest = deadline
          }
        }
      }
      return earliest
    }
  }
}

/**
 * Redraws a workspace when its handles change, and every workspace when the earliest wait runs out
 * (a pane whose wait ran out is drawn unbound and starts as it did before the wait). `schedule` again
 * after every draw.
 */
export function followServerHandles(
  environmentId: string,
  translator: Pick<ServerLayoutFrameTranslator, 'handleWaitDeadline' | 'keys' | 'rebind'>,
  receive: (frame: WorkspaceLayoutRecordsFrame) => void,
  options?: { readonly listenMirroredHandles?: boolean }
): { schedule: () => void; stop: () => void } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { schedule: () => {}, stop: () => {} }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (): void => {
    clearTimer()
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
  const stopHandles =
    options?.listenMirroredHandles === false
      ? () => {}
      : onMirroredTerminalHandlesChanged((environment, worktreeId) => {
          const frame = environment === environmentId ? translator.rebind(worktreeId) : null
          if (frame) {
            receive(frame)
          }
          schedule()
        })
  return {
    schedule,
    stop: () => {
      clearTimer()
      stopHandles()
    }
  }
}
