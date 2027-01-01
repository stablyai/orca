import {
  BrowserWindow,
  nativeTheme,
  type HandlerDetails,
  type WebContents,
  type WindowOpenHandlerResponse
} from 'electron'
import { ACTIVITY_WINDOW_FRAME_NAME } from '#shared/app-lifecycle/windows/activity-window-frame'
import { showWindowWithoutStealingFocus } from './activation/foreground-activation-policy'
import { windowOfSender } from './app-window-registry'
import { markNativeBrowserPopupWindow } from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'

/** Allows only a full window's own blank Activity window; null leaves the caller's policy in charge. */
export function activityWindowOpenResponse(
  opener: WebContents,
  details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>
): WindowOpenHandlerResponse | null {
  if (
    details.url !== 'about:blank' ||
    details.frameName !== ACTIVITY_WINDOW_FRAME_NAME ||
    details.features !== '' ||
    windowOfSender(opener)?.trust !== 'full'
  ) {
    return null
  }
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 380,
      height: 560,
      minWidth: 280,
      minHeight: 240,
      show: false,
      autoHideMenuBar: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
      // The opener's renderer draws everything; the blank page itself gets no preload.
      webPreferences: { preload: undefined, webviewTag: false, zoomMode: 'isolated' }
    }
  }
}

export function adoptActivityWindow(opener: WebContents, window: BrowserWindow): void {
  const parent = BrowserWindow.fromWebContents(opener)
  if (!parent || window.isDestroyed()) {
    window.close()
    return
  }
  // A child window stays above Orca's window and goes behind other apps with it.
  window.setParentWindow(parent)
  // Not an Orca renderer: menu edits stay native and menu commands go to a full window.
  markNativeBrowserPopupWindow(window)
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setZoomFactor(opener.getZoomFactor())
  // Its page lives in the opener's renderer, so a reload or crash there leaves it empty.
  // destroy(), not close(): a crashed renderer can't run the unload that close() waits for.
  const destroy = (): void => {
    if (!window.isDestroyed()) {
      window.destroy()
    }
  }
  const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      destroy()
    }
  }
  opener.on('did-start-navigation', onNavigation)
  opener.on('render-process-gone', destroy)
  opener.on('destroyed', destroy)
  window.once('closed', () => {
    opener.off('did-start-navigation', onNavigation)
    opener.off('render-process-gone', destroy)
    opener.off('destroyed', destroy)
  })
  showWindowWithoutStealingFocus(window)
}
