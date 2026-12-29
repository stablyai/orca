/** One failing step must not keep the rest of a guest's teardown from running. */
export function runBrowserGuestCleanupStep(stage: string, cleanup: () => void): void {
  try {
    cleanup()
  } catch {
    console.warn('[BrowserManager] Guest cleanup failed:', stage)
  }
}
