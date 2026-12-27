// Blink's computed font-size includes the frame's text zoom (Android WebView's textZoom follows the system font size).
export function frameTextZoom(probe: HTMLElement): number {
  if (!probe.style.fontSize) {
    probe.style.fontSize = '16px'
  }
  const zoom =
    Number.parseFloat(getComputedStyle(probe).fontSize) / Number.parseFloat(probe.style.fontSize)
  return zoom > 0 ? zoom : 1
}
