// Electron emits `zoom-changed` for every Ctrl+wheel, even one the page cancelled, and main turns it
// into an app zoom command. A chat visual that zoomed itself claims the gesture so that command is dropped.
const CLAIM_WINDOW_MS = 250
// The visual's claim and main's command race; while the pointer is over a visual, wait for a claim.
const CLAIM_WAIT_MS = 80

let lastClaimAt = Number.NEGATIVE_INFINITY
let hoveredVisuals = 0

export function claimNativeChatVisualWheelZoom(): void {
  lastClaimAt = performance.now()
}

/** Tracks the pointer over chat visuals; returns the matching leave callback. */
export function enterNativeChatVisual(): () => void {
  hoveredVisuals += 1
  let left = false
  return () => {
    if (!left) {
      left = true
      hoveredVisuals -= 1
    }
  }
}

function claimedSince(since: number): boolean {
  return lastClaimAt >= since - CLAIM_WINDOW_MS
}

/** Runs an app zoom command unless a chat visual already zoomed for the same Ctrl+wheel. */
export function runZoomUnlessClaimedByChatVisual(apply: () => void): void {
  const now = performance.now()
  if (claimedSince(now)) {
    return
  }
  if (hoveredVisuals === 0) {
    apply()
    return
  }
  setTimeout(() => {
    if (!claimedSince(now)) {
      apply()
    }
  }, CLAIM_WAIT_MS)
}
