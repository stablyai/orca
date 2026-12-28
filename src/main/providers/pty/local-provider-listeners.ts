type ReboundListener = () => void

// Main-owned layout discovers surviving terminals whenever the local provider is installed or replaced.
const reboundListeners = new Set<ReboundListener>()

// Re-registration must unsubscribe old provider listeners or macOS window reactivation forwards events twice.
export let localDataUnsub: (() => void) | null = null
export let localExitUnsub: (() => void) | null = null
export let localBackgroundStreamUnsub: (() => void) | null = null
export let localWriteUnavailableUnsub: (() => void) | null = null

// Provider replacement must rebind listeners or output stays attached to the disposed adapter.
let rebindProviderListeners: (() => void) | null = null

export function rebindLocalProviderListeners(): void {
  rebindProviderListeners?.()

  for (const listener of reboundListeners) {
    // One listener's failure never stops the rest or the rebind that called it.
    try {
      listener()
    } catch (error) {
      console.warn('[pty] provider rebound listener failed:', error)
    }
  }
}

export function onLocalPtyProviderRebound(listener: ReboundListener): () => void {
  reboundListeners.add(listener)
  return () => {
    reboundListeners.delete(listener)
  }
}

export function setRebindProviderListeners(fn: (() => void) | null): void {
  rebindProviderListeners = fn
}

export function setLocalDataUnsub(fn: (() => void) | null): void {
  localDataUnsub = fn
}

export function setLocalExitUnsub(fn: (() => void) | null): void {
  localExitUnsub = fn
}

export function setLocalBackgroundStreamUnsub(fn: (() => void) | null): void {
  localBackgroundStreamUnsub = fn
}

export function setLocalWriteUnavailableUnsub(fn: (() => void) | null): void {
  localWriteUnavailableUnsub = fn
}

// Detach after synthetic exits fan out and before replacing the adapter.
export function unbindLocalProviderListeners(): void {
  localDataUnsub?.()
  localExitUnsub?.()
  localBackgroundStreamUnsub?.()
  localWriteUnavailableUnsub?.()
  localDataUnsub = null
  localExitUnsub = null
  localBackgroundStreamUnsub = null
  localWriteUnavailableUnsub = null
}
