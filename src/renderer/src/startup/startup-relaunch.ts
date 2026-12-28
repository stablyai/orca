/** The restart-aborted event already restores the UI; this keeps the rejection out of unhandledrejection. */
export function relaunchFromStartupNotice(): void {
  window.api.app.relaunch().catch((error: unknown) => {
    console.warn('[startup] Restart failed:', error)
  })
}
