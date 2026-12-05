import { MAIN_WINDOW_KEY, type WindowClaim } from '../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  ClaimTarget,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import type { WindowGroupOwnership } from './window-group-service'

export async function runFocusWindowOrReopenMain(
  ports: WindowOwnershipPorts,
  windowKey: string
): Promise<boolean> {
  if (ports.windows.isLive(windowKey) && ports.windows.focusWindow(windowKey, 'focus')) {
    return true
  }
  if (windowKey === MAIN_WINDOW_KEY && ports.windows.openMainWindow) {
    const opened = await Promise.resolve(ports.windows.openMainWindow())
    if (opened) {
      ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
      return true
    }
  }
  return false
}

export async function runReopenLastClosedWindow(params: {
  readonly state: WindowOwnershipState
  readonly expectedWindowKey?: string
  readonly claim: (
    item: WindowClaim,
    target: ClaimTarget,
    bounds?: WindowBoundsRect | null
  ) => Promise<ClaimResult>
  readonly groups: Pick<WindowGroupOwnership, 'reopen'>
}): Promise<ClaimResult | null> {
  const { state, expectedWindowKey, claim } = params
  const record = state.takeLastClosedWindow(expectedWindowKey)
  const primary = record?.claims[0]
  if (!record || !primary || primary.kind === 'bot') {
    return null
  }
  const firstResult =
    record.kind === 'tab'
      ? await params.groups.reopen(record)
      : await claim(primary, 'new-window', record.bounds)
  if (!firstResult.ok) {
    if (firstResult.code === 'busy' && state.lastClosedWindow === null) {
      state.lastClosedWindow = record
      state.notifyStateChanged()
    }
    return firstResult
  }
  for (const extraClaim of record.claims.slice(1)) {
    const extraResult = await claim(extraClaim, { windowKey: firstResult.windowKey })
    if (!extraResult.ok && extraResult.code === 'invalid_target') {
      await claim(extraClaim, 'new-window')
    }
  }
  return firstResult
}
