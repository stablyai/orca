import { hasBrowserClientPageAttachedGuest } from './browser-client-page-retained-elements'

const ATTACHED_GUEST_ID_POLL_MS = 10

export function observeBrowserClientPageBootstrap(
  webview: Electron.WebviewTag,
  isAttaching: () => boolean,
  ready: () => void,
  /** Nothing loads until main restores a history, so attachment is the only signal. */
  readyOnAttach = false
): () => void {
  if (readyOnAttach) {
    return observeAttachment(webview, isAttaching, ready)
  }
  let finished = false
  const onFinished = (): void => {
    finished = true
  }
  const onStopped = (): void => {
    if (finished && isAttaching()) {
      ready()
    }
  }
  webview.addEventListener('did-finish-load', onFinished)
  webview.addEventListener('did-stop-loading', onStopped)
  return () => {
    webview.removeEventListener('did-finish-load', onFinished)
    webview.removeEventListener('did-stop-loading', onStopped)
  }
}

// Electron dispatches did-attach just before the element learns its guest's id.
function observeAttachment(
  webview: Electron.WebviewTag,
  isAttaching: () => boolean,
  ready: () => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = (): void => {
    if (!isAttaching()) {
      return
    }
    if (hasBrowserClientPageAttachedGuest(webview)) {
      ready()
    } else {
      timer = setTimeout(check, ATTACHED_GUEST_ID_POLL_MS)
    }
  }
  webview.addEventListener('did-attach', check)
  return () => {
    clearTimeout(timer)
    webview.removeEventListener('did-attach', check)
  }
}
