import type { BrowserWindow } from 'electron'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { recoverInputWithRendererCheckpoint } from '../renderer-relays/native-unload-coordinator'

const PROBE_DEADLINE_MS = 2_000

/** A live JS thread with stalled input acknowledgements needs a new document, not a killed runtime. */
export async function recoverRendererInputStall(
  window: BrowserWindow,
  isCurrent: () => boolean,
  allowReload: () => boolean
): Promise<boolean> {
  const contents = window.webContents
  const frame = contents.mainFrame
  const eligible = (): boolean =>
    isCurrent() &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized() &&
    window.isEnabled() &&
    !contents.isDestroyed() &&
    !contents.isCrashed() &&
    !contents.isLoadingMainFrame() &&
    contents.mainFrame === frame &&
    !contents.isDevToolsOpened() &&
    !isSystemSessionEnding()

  let detached = false
  const scriptAnswers = async (): Promise<boolean> =>
    eligible() &&
    (await withTimeout(contents.executeJavaScript('1'), PROBE_DEADLINE_MS, null)) === 1 &&
    eligible() &&
    !detached

  // Checked before attaching so a busy page never gets a debugger.
  if (
    contents.debugger.isAttached() ||
    !(await scriptAnswers()) ||
    contents.debugger.isAttached()
  ) {
    return false
  }
  // A direct attach: the browser debugger lease would pull the lazy browser chunk in here.
  contents.debugger.attach('1.3')
  const onDetached = (): void => {
    detached = true
  }
  contents.debugger.once('detach', onDetached)
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      // No click, key, focus change or text: exercise only Chromium's widget input acknowledgement.
      const acknowledgement = await withTimeout(
        contents.debugger
          .sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: 0,
            y: 0,
            button: 'none'
          })
          .then(
            () => 'acknowledged' as const,
            () => 'unavailable' as const
          ),
        PROBE_DEADLINE_MS,
        'timeout' as const
      )
      if (acknowledgement !== 'timeout' || !(await scriptAnswers())) {
        return false
      }
    }
  } finally {
    contents.debugger.removeListener('detach', onDetached)
    // Once our session ended, any attached debugger belongs to someone else.
    if (!detached && !contents.isDestroyed() && contents.debugger.isAttached()) {
      contents.debugger.detach()
    }
  }
  return recoverInputWithRendererCheckpoint(
    contents,
    () => eligible() && !contents.debugger.isAttached() && allowReload()
  )
}
