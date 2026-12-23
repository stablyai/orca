// Keep lifecycle callers independent of RN types.
type ForegroundAppState = {
  currentState: string | null | undefined
  addEventListener: (type: 'change', listener: (state: string) => void) => { remove: () => void }
}

type EndpointForegroundDemandArgs = {
  appState: ForegroundAppState
  isKeepAliveActive: () => boolean
  subscribeKeepAlive: (listener: () => void) => () => void
  apply: (foreground: boolean, fromBackground: boolean) => void
  /**
   * The app itself backgrounded. Needed because a keep-alive can hold the endpoint foreground
   * across the whole trip, so `apply` never sees the transition the relay's return latch needs.
   */
  onAppBackgrounded?: () => void
}

/**
 * Drives an endpoint lifecycle's foreground flag: true while the app is active or a background
 * keep-alive holds it. Applies the first value, then only changes, because re-entering
 * setForeground(true) probes and can suspend a healthy relay.
 *
 * `fromBackground` is true only for a real return from background, so a keep-alive alone flipping
 * the endpoint to foreground never reports one. A return is still delivered when the keep-alive
 * already held the flag true: MobileRelayBackgroundGrace hedges that case instead of suspending.
 */
export function startEndpointForegroundDemand({
  appState,
  isKeepAliveActive,
  subscribeKeepAlive,
  apply,
  onAppBackgrounded
}: EndpointForegroundDemandArgs): () => void {
  let appActive = appState.currentState === 'active'
  let wasBackgrounded = appState.currentState === 'background'
  let applied: boolean | null = null
  const evaluate = (): void => {
    const next = appActive || isKeepAliveActive()
    const fromBackground = appActive && wasBackgrounded
    if (next === applied && !fromBackground) {
      return
    }
    applied = next
    if (appActive) {
      wasBackgrounded = false
    }
    apply(next, fromBackground)
  }
  // Read the state from the event, as the inline listener this replaces did.
  const subscription = appState.addEventListener('change', (state) => {
    appActive = state === 'active'
    if (state === 'background') {
      wasBackgrounded = true
      onAppBackgrounded?.()
    }
    evaluate()
  })
  const unsubscribe = subscribeKeepAlive(evaluate)
  evaluate()
  return () => {
    subscription.remove()
    unsubscribe()
  }
}
