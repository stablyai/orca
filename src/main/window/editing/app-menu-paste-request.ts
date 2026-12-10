import type { WebContents } from 'electron'

// Covers the renderer's bounded clipboard read; a paste it never answers cannot be replayed later.
const PENDING_NATIVE_PASTE_TTL_MS = 10_000

type PasteRequestTarget = Pick<WebContents, 'send'>

// One record per renderer: a newer paste replaces an unanswered one instead of piling up.
const pendingNativePasteExpiry = new WeakMap<PasteRequestTarget, number>()

/** Ask the renderer to route a user paste, and let it answer with one native paste. */
export function sendAppMenuPasteRequest(webContents: PasteRequestTarget): void {
  pendingNativePasteExpiry.set(webContents, performance.now() + PENDING_NATIVE_PASTE_TTL_MS)
  webContents.send('ui:appMenuPaste')
}

export function consumePendingNativePaste(webContents: PasteRequestTarget): boolean {
  const expiresAtMs = pendingNativePasteExpiry.get(webContents)
  pendingNativePasteExpiry.delete(webContents)
  return expiresAtMs !== undefined && performance.now() <= expiresAtMs
}
