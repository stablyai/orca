import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowBoundsRect } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'
import type { WindowGroupOwnership } from './window-group-service'

export function resolveParentWindowKeyOfWindow(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): string {
  const primary = state.claimsByWindow.get(windowKey)?.[0]
  if (!primary) {
    return MAIN_WINDOW_KEY
  }
  const windows = state.currentWindowClaims()
  const roots = state.computeRootsForClaims(ports, windows)
  return parentWindowKeyOfClaim(primary, windows, roots, windowKey) ?? MAIN_WINDOW_KEY
}

export async function runReleaseWindowClaims(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly item?: WindowClaim
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
  readonly groups?: WindowGroupOwnership
}): Promise<void> {
  const { state, ports, windowKey, item, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  if (params.groups?.isTabWindow(windowKey)) {
    await params.groups.releaseNow(windowKey, item, 'release', false)
    return
  }
  const claims = state.claimsByWindow.get(windowKey)
  if (!claims || claims.length === 0) {
    return
  }
  const preview = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (preview.affectedWindowKeys.length === 0) {
    return
  }
  const closesWindow = preview.windowsToClose.includes(windowKey)
  const isBotWindow = claims.some((claim) => claim.kind === 'bot')
  const closedItem = closesWindow ? cloneWindowClaim(claims[0]) : undefined
  const boundsBeforeClose = closesWindow && !isBotWindow ? ports.windows.getBounds(windowKey) : null
  // Reopen a closed main window and wait until its renderer is subscribed so Move back never leaves zero windows or drops the toast (F1/F8).
  if (
    closesWindow &&
    !state.frozenForQuit &&
    resolveParentWindowKeyOfWindow(state, ports, windowKey) === MAIN_WINDOW_KEY &&
    !ports.windows.isLive(MAIN_WINDOW_KEY) &&
    ports.windows.openMainWindow
  ) {
    try {
      const opened = await Promise.resolve(ports.windows.openMainWindow())
      if (opened) {
        await ports.windows.waitUntilReady(MAIN_WINDOW_KEY, targetReadyTimeoutMs)
      }
    } catch (error) {
      console.warn('[window-ownership] Failed to reopen main window before release:', error)
    }
  }
  const committed = await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey, item),
    reason: 'release',
    quiesceTimeoutMs,
    ...(closedItem ? { closedItem, closingFromWindowKey: windowKey } : {})
  })
  // Only record lastClosedWindow after commit succeeds so a failed release never points Reopen at a live window (F6).
  // Bot windows are never recorded for Reopen Closed Window.
  if (committed && closesWindow && !state.frozenForQuit && !isBotWindow) {
    state.rememberClosedWindow(claims, boundsBeforeClose, windowKey)
  }
}

export async function runWindowClosedTransfer(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly bounds: WindowBoundsRect | null
  readonly quiesceTimeoutMs: number
  readonly skipQuiesce: boolean
  readonly groups?: WindowGroupOwnership
}): Promise<void> {
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, skipQuiesce } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (state.frozenForQuit || !claims || claims.length === 0) {
    return
  }
  // §6.2: a tab window's tabs go back to the workspace's owner.
  if (params.groups?.isTabWindow(windowKey)) {
    await params.groups.releaseNow(windowKey, undefined, 'window-closed', skipQuiesce)
    return
  }
  const isBotWindow = claims.some((claim) => claim.kind === 'bot')
  const closedItem = cloneWindowClaim(claims[0])
  const resolvedBounds =
    skipQuiesce || isBotWindow ? bounds : (bounds ?? ports.windows.getBounds(windowKey))
  const committed = await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey),
    reason: 'window-closed',
    quiesceTimeoutMs,
    ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {}),
    skipCloseWindows: true,
    closedItem,
    closingFromWindowKey: windowKey
  })
  // Bot windows are never recorded for Reopen Closed Window.
  if (committed && !state.frozenForQuit && !isBotWindow) {
    state.rememberClosedWindow(claims, resolvedBounds, windowKey)
  }
}

export async function runGuardedWindowClosing(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly bounds: WindowBoundsRect | null
  readonly quiesceTimeoutMs: number
  readonly enqueueMutation: (task: () => Promise<void>) => Promise<void>
  readonly groups?: WindowGroupOwnership
}): Promise<void> {
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, enqueueMutation, groups } = params
  if (windowKey === MAIN_WINDOW_KEY || state.frozenForQuit || state.closingWindows.has(windowKey)) {
    return
  }
  state.closingWindows.add(windowKey)
  try {
    await enqueueMutation(() =>
      runWindowClosedTransfer({
        state,
        ports,
        windowKey,
        bounds,
        quiesceTimeoutMs,
        skipQuiesce: false,
        groups
      })
    )
  } finally {
    state.closingWindows.delete(windowKey)
  }
}
