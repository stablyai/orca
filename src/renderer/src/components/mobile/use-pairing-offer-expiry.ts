import { useEffect, useEffectEvent } from 'react'

// Main reuses an offer only with more than a minute left, so a refresh here mints a fresh one.
export const PAIRING_OFFER_REFRESH_LEAD_MS = 60_000
// Timers stall while the computer sleeps; recheck the wall clock so a woken screen never keeps an expired code.
export const PAIRING_OFFER_WALL_CLOCK_RECHECK_MS = 15_000

/** Calls `onDue` at `expiresAt - leadMs` while this surface is mounted and visible. */
export function usePairingOfferExpiry(
  expiresAt: number | null,
  onDue: () => void,
  leadMs = PAIRING_OFFER_REFRESH_LEAD_MS,
  restoreOnReady = false
): void {
  const fire = useEffectEvent(onDue)

  useEffect(() => {
    // Hosts that send no expiry keep codes valid until scanned.
    if (expiresAt === null && !restoreOnReady) {
      return
    }
    const refreshAt = expiresAt === null ? null : expiresAt - leadMs
    return watchPairingOffer(refreshAt, restoreOnReady, () => fire())
  }, [expiresAt, leadMs, restoreOnReady])
}

function watchPairingOffer(
  refreshAt: number | null,
  restoreOnReady: boolean,
  fire: () => void
): () => void {
  let dueAt = refreshAt
  let timer: number | undefined
  const arm = (): void => {
    window.clearTimeout(timer)
    // Hidden windows recheck on return instead of minting codes nobody can see.
    if (dueAt === null || document.visibilityState === 'hidden') {
      return
    }
    timer = window.setTimeout(
      () => {
        if (dueAt === null || document.visibilityState === 'hidden') {
          return
        }
        // Not due yet (an interim recheck, or a timer firing a little early): keep waiting.
        if (Date.now() < dueAt) {
          arm()
          return
        }
        dueAt = refreshAt
        fire()
      },
      Math.min(Math.max(0, dueAt - Date.now()), PAIRING_OFFER_WALL_CLOCK_RECHECK_MS)
    )
  }
  arm()
  // The replacement listener starts on loopback. Refresh at once, before a click can leave this step,
  // or when the window is visible again.
  const unsubscribe = restoreOnReady
    ? window.api.agentStatus?.onBackendReady?.(() => {
        dueAt = 0
        if (document.visibilityState !== 'hidden') {
          dueAt = refreshAt
          fire()
        }
        arm()
      })
    : undefined
  document.addEventListener('visibilitychange', arm)
  window.addEventListener('focus', arm)
  return () => {
    unsubscribe?.()
    document.removeEventListener('visibilitychange', arm)
    window.removeEventListener('focus', arm)
    window.clearTimeout(timer)
  }
}
