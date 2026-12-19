import type { BrowserWindow } from 'electron'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { acquireElectronDebugger } from '../../browser/cdp/debugger/electron-debugger-lease'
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

  if (!eligible() || contents.debugger.isAttached()) {
    return false
  }
  const lease = acquireElectronDebugger(contents)
  let detached = false
  const onDetached = (): void => {
    detached = true
  }
  contents.debugger.once('detach', onDetached)
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!eligible() || detached) {
        return false
      }
      const live = await withTimeout(contents.executeJavaScript('1'), PROBE_DEADLINE_MS, null)
      if (live !== 1 || !eligible() || detached) {
        return false
      }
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
      if (acknowledgement !== 'timeout') {
        return false
      }
    }
    const live = await withTimeout(contents.executeJavaScript('1'), PROBE_DEADLINE_MS, null)
    if (live !== 1 || !eligible() || detached) {
      return false
    }
  } finally {
    contents.debugger.removeListener('detach', onDetached)
    lease.release()
  }
  return recoverInputWithRendererCheckpoint(
    contents,
    () => eligible() && !detached && !contents.debugger.isAttached() && allowReload()
  )
}
