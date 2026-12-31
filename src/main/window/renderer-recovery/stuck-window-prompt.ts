import { app, dialog, type BrowserWindow } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { mainProcessState } from '../../startup/main-process-state'
import { relaunchPending } from '../../startup/quit/app-relaunch'
import {
  installedBundleRestart,
  isQuittingOrUpdating
} from '../../startup/quit/installed-bundle-restart'
import { isWindowShownAndVisible } from '../visibility/main-window-visibility'

const NEW_INPUT = new Set(['rawKeyDown', 'keyDown', 'mouseDown', 'touchStart'])
type StuckWindow = { question?: AbortController; stack?: Promise<void>; stopWaiting?: () => void }
const stuckWindows = new WeakMap<BrowserWindow, StuckWindow>()
// A restart covers every window, so one question at a time is enough.
let asking = false
const isEnding = (): boolean => isQuittingOrUpdating() || relaunchPending

export function markWindowStuck(window: BrowserWindow): void {
  stuckWindows.set(window, stuckWindows.get(window) ?? {})
}

export function clearStuckWindow(window: BrowserWindow): void {
  const stuck = stuckWindows.get(window)
  stuck?.stopWaiting?.()
  stuck?.question?.abort()
  stuckWindows.delete(window)
}

/** True when the window is known to be stuck and the question took the place of the close. */
export function askInsteadOfClosing(window: BrowserWindow): boolean {
  const stuck = stuckWindows.get(window)
  if (!stuck || isEnding()) {
    return false
  }
  const minimized = window.isMinimized()
  if (minimized) {
    window.restore()
  }
  stuck.stopWaiting?.()
  // X11 reports the restore later.
  void askAboutStuckWindow(window, minimized)
  return asking
}

export async function askAboutStuckWindow(window: BrowserWindow, restoring = false): Promise<void> {
  const stuck = stuckWindows.get(window)
  if (
    asking ||
    !stuck ||
    stuck.stopWaiting ||
    !(restoring || isWindowShownAndVisible(window)) ||
    !window.isEnabled() ||
    window.webContents.isDevToolsOpened() ||
    mainProcessState.isServeMode ||
    isEnding()
  ) {
    return
  }
  const question = (stuck.question = new AbortController())
  const dismiss = (): void => question.abort()
  asking = true
  app.once('before-quit', dismiss)
  try {
    // Running script answers at once; a page waiting for graphics cannot, so ask only once.
    const { mainFrame } = window.webContents
    stuck.stack ??= Promise.try(async () => mainFrame.collectJavaScriptCallStack())
      .catch(() => {})
      .then(() => void (stuck.stack = undefined))
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      buttons: [
        translateMain('rendererRecovery.restart', 'Restart Orca'),
        translateMain('stuckWindow.keepWaiting', 'Keep Waiting')
      ],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: 'Orca',
      message: translateMain('stuckWindow.message', "Orca isn't responding"),
      detail: translateMain(
        'stuckWindow.detail',
        'Restarting keeps terminals running, but may interrupt chats and lose unsaved changes.'
      ),
      signal: question.signal
    })
    if (question.signal.aborted || isEnding()) {
      return
    }
    if (response !== 0) {
      return waitForNewInput(window, stuck)
    }
    await installedBundleRestart.requestRestart('window-unresponsive')
    // Closing any window waits for the graphics process, so a hung one would block the restart for good.
    const graphics = app.getAppMetrics().find(({ type }) => type === 'GPU')
    if (graphics && stuck.stack !== undefined && !question.signal.aborted) {
      process.kill(graphics.pid, 'SIGKILL')
    }
  } catch (error) {
    console.warn('[window] Could not ask about a stuck window:', error)
  } finally {
    app.removeListener('before-quit', dismiss)
    asking = false
  }
}

/** Chromium still reports input from before the answer, so `unresponsive` alone does not mean new input. */
function waitForNewInput(window: BrowserWindow, stuck: StuckWindow): void {
  const contents = window.webContents
  const onInput = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (NEW_INPUT.has(input.type)) {
      stuck.stopWaiting?.()
    }
  }
  stuck.stopWaiting = () => {
    contents.off('input-event', onInput)
    stuck.stopWaiting = undefined
  }
  contents.on('input-event', onInput)
}
