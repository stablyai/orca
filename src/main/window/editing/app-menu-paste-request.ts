import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'

// Covers the renderer's bounded clipboard read; a request it never answers cannot paste later.
const APP_MENU_PASTE_REQUEST_TTL_MS = 10_000

type PasteRequestTarget = Pick<WebContents, 'send'>

const pendingRequests = new WeakMap<PasteRequestTarget, Map<string, number>>()

/** Ask the renderer to route a user paste; the id lets a dashboard popout answer it with native paste once. */
export function sendAppMenuPasteRequest(webContents: PasteRequestTarget): void {
  const now = performance.now()
  const requests = pendingRequests.get(webContents) ?? new Map<string, number>()
  for (const [id, expiresAtMs] of requests) {
    if (expiresAtMs < now) {
      requests.delete(id)
    }
  }
  const nativePasteRequestId = randomUUID()
  requests.set(nativePasteRequestId, now + APP_MENU_PASTE_REQUEST_TTL_MS)
  pendingRequests.set(webContents, requests)
  webContents.send('ui:appMenuPaste', { nativePasteRequestId })
}

export function consumeAppMenuPasteRequest(
  webContents: PasteRequestTarget,
  nativePasteRequestId: unknown
): boolean {
  const requests = pendingRequests.get(webContents)
  if (typeof nativePasteRequestId !== 'string' || !requests) {
    return false
  }
  const expiresAtMs = requests.get(nativePasteRequestId)
  requests.delete(nativePasteRequestId)
  return expiresAtMs !== undefined && performance.now() <= expiresAtMs
}
