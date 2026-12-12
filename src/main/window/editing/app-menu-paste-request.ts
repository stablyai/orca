import type { WebContents } from 'electron'

// Covers the renderer's bounded clipboard read; a paste it never answers cannot be replayed later.
const PENDING_NATIVE_PASTE_TTL_MS = 10_000

type PasteRequestTarget = Pick<WebContents, 'send'>

type PendingNativePastes = { count: number; expiresAtMs: number }

// Counts requests per renderer so a held Cmd+V or a stalled main does not drop a queued paste.
const pendingNativePastes = new WeakMap<PasteRequestTarget, PendingNativePastes>()

function unexpiredPendingNativePastes(
  webContents: PasteRequestTarget
): PendingNativePastes | undefined {
  const pending = pendingNativePastes.get(webContents)
  if (pending && performance.now() <= pending.expiresAtMs) {
    return pending
  }
  pendingNativePastes.delete(webContents)
  return undefined
}

/** Record one authorized pending native paste without sending a duplicate app-menu event. */
export function authorizePendingNativePaste(webContents: PasteRequestTarget): void {
  const count = (unexpiredPendingNativePastes(webContents)?.count ?? 0) + 1
  pendingNativePastes.set(webContents, {
    count,
    expiresAtMs: performance.now() + PENDING_NATIVE_PASTE_TTL_MS
  })
}

/** Ask the renderer to route a user paste, and let it answer with one native paste. */
export function sendAppMenuPasteRequest(webContents: PasteRequestTarget): void {
  authorizePendingNativePaste(webContents)
  webContents.send('ui:appMenuPaste')
}

export function consumePendingNativePaste(webContents: PasteRequestTarget): boolean {
  const pending = unexpiredPendingNativePastes(webContents)
  if (!pending) {
    return false
  }
  if (pending.count > 1) {
    pending.count -= 1
  } else {
    pendingNativePastes.delete(webContents)
  }
  return true
}
