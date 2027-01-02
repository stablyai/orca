import { BrowserWindow, type WebContents } from 'electron'
import { isRecord } from '#shared/validation/record'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { readCaptureViewport, type CaptureViewport, type WindowDipSize } from './cdp-capture-scale'
import { withTimeout } from './cdp-command-timeout'

/** DIP size of the host window a webview guest draws into; top-level pages resize for capture. */
function readHostWindowDipSize(webContents: WebContents): WindowDipSize | null {
  try {
    const host = webContents.hostWebContents
    const window = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null
    if (!window || window.isDestroyed()) {
      return null
    }
    const normal = window.isMinimized() ? window.getNormalBounds() : null
    const [width, height] = normal ? [normal.width, normal.height] : window.getContentSize()
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      return null
    }
    return { width, height }
  } catch {
    return null
  }
}

/** Reads what a capture may ask for; layout and script answer before the page draws. */
export async function measureCaptureViewport(
  webContents: WebContents,
  timeoutMs: number
): Promise<CaptureViewport | null> {
  const deadline = Date.now() + timeoutMs
  const read = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    withTimeout(
      sendGuestCdpCommand(webContents, method, params),
      Math.max(0, deadline - Date.now()),
      'Screenshot timed out — the browser page did not respond.'
    )
  const metrics = await read('Page.getLayoutMetrics', {})
  // CDP, not executeJavaScript: Electron holds that until the page stops loading.
  const evaluated = await read('Runtime.evaluate', {
    expression: 'window.devicePixelRatio',
    returnByValue: true
  }).catch(() => null)
  const ratio = isRecord(evaluated) && isRecord(evaluated.result) ? evaluated.result.value : null
  const hostDip = readHostWindowDipSize(webContents)
  return readCaptureViewport(metrics, typeof ratio === 'number' ? ratio : null, hostDip)
}
