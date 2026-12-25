import type { PluginViewRequest } from '../../../../../shared/plugins/view/plugin-view-protocol'

const FOCUS_TIMEOUT_MS = 5_000

let focusTurn = 0

/** One `open --focus`, from its arrival: a later open, the person's own input or the deadline ends it. */
export type PluginPanelFocusTicket = { current(): boolean; end(): void }

/** Taken as the request arrives, before anything loads: input from then on must win. Any other open of
 *  a panel ends a focus that still waits; null when `request` asks for none. */
export function takePluginPanelFocusTicket(
  request: PluginViewRequest
): PluginPanelFocusTicket | null {
  if (request.kind !== 'open-panel' || (!request.focus && request.capture?.ifShown)) {
    return null
  }
  const turn = ++focusTurn
  if (!request.focus) {
    return null
  }
  const giveUpAt = performance.now() + FOCUS_TIMEOUT_MS
  const focusedAtArrival = document.activeElement
  let moved = false
  const onInput = (): void => {
    moved = true
  }
  // Input inside a guest never reaches this window; it only shows as that guest taking the focus.
  const inAnotherGuest = (): boolean => {
    const active = document.activeElement
    return active?.tagName === 'WEBVIEW' && active !== focusedAtArrival
  }
  window.addEventListener('pointerdown', onInput, true)
  window.addEventListener('keydown', onInput, true)
  return {
    current: () =>
      turn === focusTurn && !moved && !inAnotherGuest() && performance.now() < giveUpAt,
    end: () => {
      window.removeEventListener('pointerdown', onInput, true)
      window.removeEventListener('keydown', onInput, true)
    }
  }
}
