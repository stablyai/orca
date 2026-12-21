const appliedFits = new WeakMap<HTMLElement, number>()
const reported = new WeakMap<HTMLElement, { guestId: number; scale: number; frame?: number }>()

export function reportBrowserPageFitScale(
  content: HTMLElement,
  scale = appliedFits.get(content) ?? 1
): void {
  const report = window.api?.browser.reportScreencastFitScale
  if (!report) {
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
    if (!previous && scale === 1) {
      reported.set(content, { guestId, scale })
      report(guestId, scale)
      return
    }
    if (previous?.frame !== undefined) {
      cancelAnimationFrame(previous.frame)
    }
    const next: { guestId: number; scale: number; frame?: number } = { guestId, scale }
    reported.set(content, next)
    // Zero refuses wheels until the changed transform has reached the compositor.
    report(guestId, 0)
    next.frame = requestAnimationFrame(() => {
      next.frame = requestAnimationFrame(() => {
        if (reported.get(content) === next && content.isConnected) {
          report(guestId, scale)
        } else if (reported.get(content) === next) {
          reported.delete(content)
        }
        next.frame = undefined
      })
    })
  } catch {
    // A guest that is not attached yet reports when its viewport is reapplied at dom-ready.
  }
}
