// A frame that adds panes paints, and its terminal draws, before the next frame applies: a binding frame never delays the new pane.
import type { AppState } from '@/store/types'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

type Layouts = AppState['terminalLayoutsByTabId']

/** After a flush that added panes, the next waits for their first paint; `flushNow` runs it then. */
export function panePaintGate(flushNow: () => void): {
  waiting: () => boolean
  afterFlush: (before: Layouts, after: Layouts) => void
  /** Runs `run` once the store shows the frames received so far: held frames' positions wait for their flush. */
  afterShown: (run: () => void) => void
} {
  let waiting = false
  let shown: (() => void)[] = []
  return {
    waiting: () => waiting,
    afterShown: (run) => {
      if (waiting) {
        shown.push(run)
      } else {
        queueMicrotask(run)
      }
    },
    afterFlush: (before, after) => {
      if (waiting || !framesAddedPanes(before, after)) {
        return
      }
      waiting = true
      afterPaneFirstFrames(() => {
        waiting = false
        flushNow()
        const runs = shown
        shown = []
        for (const run of runs) {
          run()
        }
      })
    }
  }
}

/** Whether `after` has a tab with more panes than `before` (a new tab counts). */
function framesAddedPanes(before: Layouts, after: Layouts): boolean {
  if (before === after) {
    return false
  }
  for (const [tabId, layout] of Object.entries(after)) {
    const prior = before[tabId]
    if (
      layout !== prior &&
      collectLeafIds(layout?.root).length > collectLeafIds(prior?.root).length
    ) {
      return true
    }
  }
  return false
}

// A hidden window may never paint: the wait ends anyway.
const PAINT_WAIT_MS = 100

/** Runs `then` once the pane's first two frames painted, or at once in a window that cannot paint. */
function afterPaneFirstFrames(then: () => void): void {
  if (
    typeof requestAnimationFrame !== 'function' ||
    typeof document === 'undefined' ||
    document.visibilityState === 'hidden'
  ) {
    queueMicrotask(then)
    return
  }
  let ran = false
  const run = (): void => {
    if (!ran) {
      ran = true
      clearTimeout(fallback)
      then()
    }
  }
  const fallback = setTimeout(run, PAINT_WAIT_MS)
  // Two frames: the one that paints the pane, then the one its terminal draws its first rows in.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // A task posted from the animation frame runs after that frame paints.
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.close()
        run()
      }
      channel.port2.postMessage(null)
    })
  )
}
