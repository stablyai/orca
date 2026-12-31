// Blink's computed font-size includes the frame's text zoom (Android WebView's textZoom follows the system font size).
export function frameTextZoom(probe: HTMLElement): number {
  if (!probe.style.fontSize) {
    probe.style.fontSize = '16px'
  }
  const zoom =
    Number.parseFloat(getComputedStyle(probe).fontSize) / Number.parseFloat(probe.style.fontSize)
  return zoom > 0 ? zoom : 1
}

export function pageTextZoom(document: Document, textSizeAdjust = 'inherit'): number {
  const probe = document.createElement('span')
  probe.style.setProperty('-webkit-text-size-adjust', textSizeAdjust)
  document.body.appendChild(probe)
  const zoom = frameTextZoom(probe)
  probe.remove()
  return zoom
}
