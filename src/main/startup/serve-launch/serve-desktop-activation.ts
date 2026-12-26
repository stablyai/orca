import type { RuntimeDesktopWindowStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type ActivationGateState = Exclude<RuntimeDesktopWindowStatus, 'available' | 'openable'> | 'ready'

export type DesktopActivationRequest = {
  background?: boolean
  /** The user launched Orca again, so a hidden background process must show its window. */
  userLaunch?: boolean
}

export type ServeDesktopActivationGate = {
  getState: () => ActivationGateState
  requestActivation: (request?: DesktopActivationRequest) => void
  markReady: () => void
  markBlocked: (reason: string) => void
}

export const SERVE_DESKTOP_ACTIVATION_BLOCKED_REASON = 'persistent PTY provider unavailable'
export const SERVE_OWN_VIRTUAL_DISPLAY_BLOCKED_REASON = 'serve runs on its own virtual display'

/** Fail closed unless daemon-backed PTYs can survive desktop promotion and renderer reattachment (#8457). */
export function settleServeDesktopActivation(
  gate: ServeDesktopActivationGate,
  options: { hasPersistentPtyProvider: boolean; onOwnVirtualDisplay: boolean }
): void {
  if (!options.hasPersistentPtyProvider) {
    gate.markBlocked(SERVE_DESKTOP_ACTIVATION_BLOCKED_REASON)
    return
  }
  // Nobody sees a window on Orca's own Xvfb, and it keeps rendering until serve restarts (#64575).
  if (options.onOwnVirtualDisplay) {
    gate.markBlocked(SERVE_OWN_VIRTUAL_DISPLAY_BLOCKED_REASON)
    return
  }
  gate.markReady()
}

/** Release queued activations only after the startup opener returns, so they focus its window instead of creating a duplicate. */
export function releaseDesktopActivationAfter<TArgs extends unknown[], TResult>(
  gate: ServeDesktopActivationGate | null,
  open: (...args: TArgs) => TResult
): (...args: TArgs) => TResult {
  return (...args) => {
    const result = open(...args)
    if (result instanceof Promise) {
      void result.then(
        () => gate?.markReady(),
        () => {}
      )
    } else {
      gate?.markReady()
    }
    return result
  }
}

export function createServeDesktopActivationGate(options: {
  initialState: 'initializing' | 'ready'
  activateWindow: (request: DesktopActivationRequest) => void
  onBlocked?: (reason: string) => void
}): ServeDesktopActivationGate {
  let state: ActivationGateState = options.initialState
  let pendingActivation: DesktopActivationRequest | null = null
  let blockedReason = 'desktop activation is unavailable'

  return {
    getState: () => state,
    requestActivation: (request = {}) => {
      if (state === 'ready') {
        options.activateWindow(request)
        return
      }
      if (state === 'initializing') {
        // Any queued user activation keeps its claim to the foreground.
        const background = request.background === true && pendingActivation?.background !== false
        const userLaunch = request.userLaunch === true || pendingActivation?.userLaunch === true
        pendingActivation = { background, userLaunch }
        return
      }
      options.onBlocked?.(blockedReason)
    },
    markReady: () => {
      if (state !== 'initializing') {
        return
      }
      state = 'ready'
      if (pendingActivation) {
        const request = pendingActivation
        pendingActivation = null
        options.activateWindow(request)
      }
    },
    markBlocked: (reason) => {
      if (state !== 'initializing') {
        return
      }
      state = 'blocked'
      blockedReason = reason
      if (pendingActivation) {
        pendingActivation = null
        options.onBlocked?.(blockedReason)
      }
    }
  }
}
