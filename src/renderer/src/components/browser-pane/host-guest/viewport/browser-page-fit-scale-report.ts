const appliedFits = new WeakMap<HTMLElement, number>()
const reported = new WeakMap<HTMLElement, { guestId: number; scale: number }>()

export function reportBrowserPageFitScale(
  content: HTMLElement,
  scale = appliedFits.get(content) ?? 1
): void {
  if (!window.api?.browser.reportScreencastFitScale) {
    return
  }
  appliedFits.set(content, scale)
  try {
    const guest = content.querySelector<Electron.WebviewTag>('webview')
    if (!guest) {
      return
    }
    const guestId = guest.getWebContentsId()
    const previous = reported.get(content)
    if (previous?.guestId === guestId && previous.scale === scale) {
      return
    }
    reported.set(content, { guestId, scale })
    window.api.browser.reportScreencastFitScale(guestId, scale)
  } catch {
    // A guest that is not attached yet reports when its viewport is reapplied at dom-ready.
  }
}
