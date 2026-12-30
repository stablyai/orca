import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'

const DIALOG_CLOSE_FALLBACK_MS = 1000

// Why: the account dialog restores focus after its exit animation, which would steal a focus handed off earlier.
export function runAfterDialogFocusRestore(run: () => void): void {
  let scheduled = false
  const deliver = (): void => {
    if (scheduled) {
      return
    }
    scheduled = true
    stopWatching()
    window.clearTimeout(fallback)
    requestAnimationFrame(run)
  }
  const stopWatching = subscribeOverlayCloses(deliver)
  const fallback = window.setTimeout(deliver, DIALOG_CLOSE_FALLBACK_MS)
  if (!document.querySelector('[role="dialog"]')) {
    deliver()
  }
}
