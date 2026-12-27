import { randomUUID } from 'node:crypto'
import {
  BROWSER_EXTENSION_INSTALL_PROMPT_CLOSED_CHANNEL,
  BROWSER_EXTENSION_INSTALL_PROMPT_REQUESTED_CHANNEL,
  type BrowserExtensionInstallPromptRequest,
  type BrowserExtensionInstallPromptResponse
} from '../../../../shared/browser/extensions/browser-extension-webstore'

/** Main → renderer round trip for Orca's install/uninstall confirmation (mirrors the passkey picker). */

export const BROWSER_EXTENSION_INSTALL_PROMPT_TIMEOUT_MS = 5 * 60_000

/**
 * 'declined' is a renderer answer of accepted:false (the user, or the dialog unmounting at teardown);
 * 'closed' is a timeout, an abort, or the renderer or page going away.
 */
export type BrowserExtensionInstallPromptOutcome = 'accepted' | 'declined' | 'closed'

type PendingPrompt = {
  renderer: Electron.WebContents
  settle: (outcome: BrowserExtensionInstallPromptOutcome) => void
}

const pendingPrompts = new Map<string, PendingPrompt>()

/** Resolves true only when the user accepts. */
export async function requestBrowserExtensionInstallPrompt(
  renderer: Electron.WebContents,
  prompt: Omit<BrowserExtensionInstallPromptRequest, 'requestId'>,
  guest?: Electron.WebContents,
  signal?: AbortSignal
): Promise<boolean> {
  return (
    (await requestBrowserExtensionInstallOutcome(renderer, prompt, guest, signal)) === 'accepted'
  )
}

/**
 * Asks the renderer to confirm. Resolves 'closed' on timeout, abort, or when the renderer or the page
 * that asked (`guest`) goes away or navigates to another document.
 */
export function requestBrowserExtensionInstallOutcome(
  renderer: Electron.WebContents,
  prompt: Omit<BrowserExtensionInstallPromptRequest, 'requestId'>,
  guest?: Electron.WebContents,
  signal?: AbortSignal
): Promise<BrowserExtensionInstallPromptOutcome> {
  if (renderer.isDestroyed() || guest?.isDestroyed() || signal?.aborted) {
    return Promise.resolve('closed')
  }
  const requestId = randomUUID()
  return new Promise((resolve) => {
    let settled = false
    const close = (): void => settle('closed')
    const timer = setTimeout(close, BROWSER_EXTENSION_INSTALL_PROMPT_TIMEOUT_MS)
    const watched: Electron.WebContents[] = guest ? [renderer, guest] : [renderer]
    function settle(outcome: BrowserExtensionInstallPromptOutcome): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      pendingPrompts.delete(requestId)
      signal?.removeEventListener('abort', close)
      for (const contents of watched) {
        contents.removeListener('destroyed', close)
        contents.removeListener('render-process-gone', close)
        contents.removeListener('did-navigate', close)
      }
      try {
        if (!renderer.isDestroyed()) {
          renderer.send(BROWSER_EXTENSION_INSTALL_PROMPT_CLOSED_CHANNEL, { requestId })
        }
      } catch {
        // Renderer went away between the check and the send.
      }
      resolve(outcome)
    }
    pendingPrompts.set(requestId, { renderer, settle })
    signal?.addEventListener('abort', close, { once: true })
    for (const contents of watched) {
      contents.once('destroyed', close)
      contents.once('render-process-gone', close)
      // Why did-navigate: committed top-frame documents only, not store or Settings SPA routes.
      contents.once('did-navigate', close)
    }
    try {
      renderer.send(BROWSER_EXTENSION_INSTALL_PROMPT_REQUESTED_CHANNEL, { ...prompt, requestId })
    } catch {
      close()
    }
  })
}

export function respondToBrowserExtensionInstallPrompt(
  sender: Electron.WebContents,
  response: BrowserExtensionInstallPromptResponse
): boolean {
  const pending = pendingPrompts.get(response.requestId)
  if (!pending || pending.renderer.id !== sender.id) {
    return false
  }
  pending.settle(response.accepted ? 'accepted' : 'declined')
  return true
}
