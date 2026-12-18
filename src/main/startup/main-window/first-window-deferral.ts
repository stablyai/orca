import { app, type BrowserWindow } from 'electron'
import { isHiddenHelperContents } from '../../browser/hidden-helper-window'

const pendingTasks: (() => void)[] = []
let draining = false

// One task per macrotask: on cold Windows each first require can block for seconds under Defender,
// and running them all in one tick froze the fresh window into "Not Responding".
function runNextDeferredTask(): void {
  const task = pendingTasks.shift()
  if (!task) {
    draining = false
    return
  }
  // Catch deferred failures because uncaughtException is fatal outside the readiness chain.
  try {
    task()
  } catch (error) {
    console.warn('[startup] deferred first-window task failed', error)
  }
  setImmediate(runNextDeferredTask)
}

function enqueueDeferredTask(task: () => void): void {
  pendingTasks.push(task)
  if (!draining) {
    draining = true
    // Yield so the window paints first.
    setImmediate(runNextDeferredTask)
  }
}

/** Defer noncritical disk/probe work until first paint; fallback handles headless serve and GPU failures that never emit ready-to-show. */
export function runAfterFirstWindowShown(task: () => void, fallbackMs: number): void {
  let ran = false
  const run = (): void => {
    if (ran) {
      return
    }
    ran = true
    clearTimeout(fallback)
    enqueueDeferredTask(task)
  }
  const fallback = setTimeout(run, fallbackMs)
  fallback.unref?.()
  const waitForAppWindow = (): void => {
    app.once('browser-window-created', (_event: Electron.Event, window: BrowserWindow) => {
      // A hidden helper (such as a launch cookie restore's) is not the first app window.
      if (isHiddenHelperContents(window.webContents)) {
        waitForAppWindow()
        return
      }
      window.once('ready-to-show', run)
    })
  }
  waitForAppWindow()
}
