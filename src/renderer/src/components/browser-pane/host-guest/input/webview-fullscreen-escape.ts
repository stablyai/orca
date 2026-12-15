import { addAppKeyListener } from '../../../../lib/keyboard/app-keyboard-router'

// Why: a page's HTML fullscreen fills the window with its <webview>, but Chromium's Esc only reaches the page while it holds focus.
function exitWebviewFullscreenOnEscape(event: KeyboardEvent): void {
  if (
    event.key !== 'Escape' ||
    event.isComposing ||
    document.fullscreenElement?.tagName !== 'WEBVIEW'
  ) {
    return
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  void document.exitFullscreen().catch(() => {})
}

export function installWebviewFullscreenEscape(): void {
  addAppKeyListener('keydown', exitWebviewFullscreenOnEscape, { first: true })
}
