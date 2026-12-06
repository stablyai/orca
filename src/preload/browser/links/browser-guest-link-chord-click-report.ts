import type { BrowserGuestLinkChordClick } from '../../../shared/browser/guest-lifecycle/browser-guest-link-chord-click'

/** Electron omits modifiers on guest mouse events, so the isolated world reports trusted Shift+Cmd/Ctrl primary clicks. */
export function installBrowserGuestLinkChordClickReport(
  send: (click: BrowserGuestLinkChordClick) => void
): void {
  const report = (event: MouseEvent): void => {
    if (
      event.isTrusted &&
      event.button === 0 &&
      event.shiftKey &&
      !event.altKey &&
      (event.metaKey || event.ctrlKey)
    ) {
      send({
        shiftKey: true,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: false
      })
    }
  }
  // Capture on window runs before page listeners can stop propagation.
  window.addEventListener('click', report, true)
}
