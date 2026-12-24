import { safeOrigin } from '../../browser-event-origin'
import { openPopupWithOriginBar } from '../../popups/presentation/popup-origin-bar-window'
import type { PopupChildWindowOptions } from '../../popups/presentation/browser-popup-window-contract'

type ManagedPopupChildWindowInput = {
  openerGuest: Electron.WebContents
  targetUrl: string
  options: PopupChildWindowOptions
  preparePopupContents(contents: Electron.WebContents): boolean
  onPopupEvent(action: 'opened-in-orca' | 'blocked', origin: string): void
  onWindowPopupOpened(origin: string): void
}

export function openManagedPopupChildWindow(
  input: ManagedPopupChildWindowInput
): Electron.WebContents {
  const { openerGuest, targetUrl, options } = input
  const popup = openPopupWithOriginBar(options, targetUrl, input.preparePopupContents)
  const opened = Boolean(options.webContents || options.nativeWindow || options.loadInitialUrl)
  const origin = safeOrigin(targetUrl)
  input.onPopupEvent(opened ? 'opened-in-orca' : 'blocked', origin)
  if (opened) {
    input.onWindowPopupOpened(origin)
  }
  // Close session-bearing popups with their owning guest to avoid orphan windows.
  const closePopupWithOpener = (): void => popup.close()
  openerGuest.once('destroyed', closePopupWithOpener)
  popup.onClosed(() => {
    if (!openerGuest.isDestroyed()) {
      openerGuest.off('destroyed', closePopupWithOpener)
    }
  })
  return popup.contentWebContents
}
