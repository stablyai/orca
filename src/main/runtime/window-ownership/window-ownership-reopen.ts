import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { WindowGroupOwnership } from './window-group-service'
import { reopenMainWindowIfNeeded, runWindowClosedTransfer } from './window-ownership-close-release'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export async function runFocusWindowOrReopenMain(
  ports: WindowOwnershipPorts,
  windowKey: string,
  onCrashedSecondary?: (windowKey: string, expectedRendererId?: number | null) => Promise<void>
): Promise<boolean> {
  if (ports.windows.isLive(windowKey) && ports.windows.focusWindow(windowKey, 'focus')) {
    return true
  }
  if (windowKey !== MAIN_WINDOW_KEY && ports.windows.isCrashed?.(windowKey)) {
    const crashedRendererId = ports.windows.getRendererId?.(windowKey) ?? null
    await onCrashedSecondary?.(windowKey, crashedRendererId)
    return ports.windows.isLive(windowKey) && ports.windows.focusWindow(windowKey, 'focus')
  }
  if (windowKey === MAIN_WINDOW_KEY) {
    if (ports.windows.isCrashed?.(MAIN_WINDOW_KEY)) {
      return ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
    }
    if (ports.windows.openMainWindow) {
      const opened = await Promise.resolve(ports.windows.openMainWindow())
      if (opened) {
        ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
        return true
      }
    }
  }
  return false
}

function isTargetRendererStillDead(
  ports: WindowOwnershipPorts,
  windowKey: string,
  expectedRendererId: number | null
): boolean {
  if (ports.windows.isLive(windowKey)) {
    return false
  }
  if (ports.windows.isCrashed && !ports.windows.isCrashed(windowKey)) {
    return false
  }
  if (expectedRendererId !== null && ports.windows.getRendererId) {
    return ports.windows.getRendererId(windowKey) === expectedRendererId
  }
  return true
}

export async function runReleaseDeadSecondaryWindow(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly expectedRendererId?: number | null
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
  readonly groups?: WindowGroupOwnership
}): Promise<void> {
  const { state, ports, windowKey, quiesceTimeoutMs, targetReadyTimeoutMs, groups } = params
  const expectedRendererId = params.expectedRendererId ?? null
  if (
    windowKey === MAIN_WINDOW_KEY ||
    state.frozenForQuit ||
    !isTargetRendererStillDead(ports, windowKey, expectedRendererId)
  ) {
    return
  }
  const claims = state.claimsByWindow.get(windowKey)
  if (claims && claims.length > 0) {
    await reopenMainWindowIfNeeded({
      state,
      ports,
      releasedByWindow: new Map([[windowKey, claims]]),
      targetReadyTimeoutMs,
      logLabel: 'renderer crash recovery'
    })
    // Abort without releasing or destroying if the secondary recovered or was replaced while awaiting main.
    if (state.frozenForQuit || !isTargetRendererStillDead(ports, windowKey, expectedRendererId)) {
      return
    }
    await runWindowClosedTransfer({
      state,
      ports,
      windowKey,
      bounds: null,
      quiesceTimeoutMs,
      skipQuiesce: true,
      groups
    })
  }
  if (!state.frozenForQuit && isTargetRendererStillDead(ports, windowKey, expectedRendererId)) {
    ports.windows.destroyWindow(windowKey)
  }
}
