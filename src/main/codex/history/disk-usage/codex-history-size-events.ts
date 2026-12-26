let announce = (): void => {}

/** Orca freed history outside a workspace cleanup run, whose own notice covers what it deletes. */
export function notifyCodexHistorySizeChanged(): void {
  try {
    announce()
  } catch (error) {
    // The cleanup calling this still has its worker to stop.
    console.warn('[codex-history] Size change not announced:', error)
  }
}

/** Tells every client to read the size again; the latest runtime's announcer replaces the last. */
export function announceCodexHistorySizeChanges(next: () => void): void {
  announce = next
}
