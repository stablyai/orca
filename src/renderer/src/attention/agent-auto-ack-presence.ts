import { DESKTOP_AWAY_SECONDS } from '../../../shared/app-lifecycle/presence/desktop-away-threshold'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

// Only trusted renderer input stamps presence; main’s below-idle-threshold answer applies to that scan and must not extend the presence window again.
let presenceGated = true
let presentAt = Number.NEGATIVE_INFINITY

/** False where there is no native idle query (browsers): the window gate stands alone. */
export function setPresenceGated(gated: boolean): void {
  presenceGated = gated
  presentAt = Number.NEGATIVE_INFINITY
}

export function notePresence(): void {
  presentAt = Date.now()
}

/** Trusted input within the desktop away threshold, or no idle query to ask (browsers). */
export function isPresenceConfirmed(): boolean {
  return !presenceGated || Date.now() - presentAt < DESKTOP_AWAY_SECONDS * 1000
}

/** How long presence holds without new input; null where it is not gated (browsers). */
export function presenceRemainingMs(): number | null {
  return presenceGated
    ? Math.max(0, Math.round(DESKTOP_AWAY_SECONDS * 1000 - (Date.now() - presentAt)))
    : null
}

export function createAutoAckPresenceCheck(readAway: () => Promise<boolean | undefined>): {
  request: (screen: object, onPresent: () => void) => void
  dispose: () => void
} {
  let disposed = false
  let pending: object | undefined
  let next: { screen: object; onPresent: () => void } | undefined

  function request(screen: object, onPresent: () => void): void {
    if (disposed) {
      return
    }
    if (pending) {
      if (pending !== screen) {
        next = { screen, onPresent }
      }
      return
    }
    pending = screen
    void readAway()
      .then((away) => {
        if (!disposed && away === false) {
          onPresent()
        }
      })
      .catch(() => {})
      .finally(() => {
        pending = undefined
        const queued = next
        next = undefined
        if (queued) {
          request(queued.screen, queued.onPresent)
        }
      })
  }
  return {
    request,
    dispose() {
      disposed = true
      next = undefined
    }
  }
}

export function subscribeAutoAckPresenceSignals(
  onRescan: () => void,
  onInput: () => void
): () => void {
  const input = (event: Event): void => {
    if (event.isTrusted) {
      onInput()
    }
  }
  document.addEventListener('visibilitychange', onRescan)
  window.addEventListener('focus', onRescan)
  window.addEventListener('pointerdown', input, { passive: true })
  window.addEventListener('pointermove', input, { passive: true })
  window.addEventListener('wheel', input, { passive: true })
  // Why capture: xterm stops the keydowns it handles before they bubble to the window.
  addAppKeyListener('keydown', input)
  return () => {
    document.removeEventListener('visibilitychange', onRescan)
    window.removeEventListener('focus', onRescan)
    window.removeEventListener('pointerdown', input)
    window.removeEventListener('pointermove', input)
    window.removeEventListener('wheel', input)
    removeAppKeyListener('keydown', input)
  }
}
