// Chromium requests (Electron net.fetch on the desktop) reject with `new Error('net::ERR_*')` and no `code`.
export function chromiumNetError(error: unknown): string | null {
  return error instanceof Error && /^net::ERR_[A-Z0-9_]+$/.test(error.message)
    ? error.message
    : null
}
