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

/** A tab window's tabs in order, read before the commit can merge its groups back into their strips. */
function tabIdsOfTabWindow(
  ports: WindowOwnershipPorts,
  claims: readonly WindowClaim[]
): readonly string[] | undefined {
  const primary = claims[0]
  if (primary?.kind !== 'group' || !ports.layout.tabIdsOfGroups) {
    return undefined
  }
  const groupIds = claims.flatMap((claim) => (claim.kind === 'group' ? [claim.groupId] : []))
  return ports.layout.tabIdsOfGroups(primary.hostId, primary.workspaceKey, groupIds)
}

export async function runReleaseWindowClaims(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly item?: WindowClaim
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
}): Promise<void> {
  const { state, ports, windowKey, item, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (!claims || claims.length === 0) {
    return
  }
  const preview = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (preview.affectedWindowKeys.length === 0) {
    return
  }
  const closesWindow = preview.windowsToClose.includes(windowKey)
  const closedItem = closesWindow ? cloneWindowClaim(claims[0]) : undefined
  const boundsBeforeClose = closesWindow ? ports.windows.getBounds(windowKey) : null
  const closedTabIds = closesWindow ? tabIdsOfTabWindow(ports, claims) : undefined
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
    ...(closedItem ? { closedItem, closedTabIds, closingFromWindowKey: windowKey } : {})
  })
  // Only record lastClosedWindow after commit succeeds so a failed release never points Reopen at a live window (F6).
  if (committed && closesWindow && !state.frozenForQuit) {
    state.rememberClosedWindow(claims, boundsBeforeClose, windowKey, closedTabIds)
  }
}

export async function runWindowClosedTransfer(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly bounds: WindowBoundsRect | null
  readonly quiesceTimeoutMs: number
  readonly skipQuiesce: boolean
}): Promise<void> {
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, skipQuiesce } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (state.frozenForQuit || !claims || claims.length === 0) {
    return
  }
  const closedItem = cloneWindowClaim(claims[0])
  const resolvedBounds = skipQuiesce ? bounds : (bounds ?? ports.windows.getBounds(windowKey))
  const closedTabIds = tabIdsOfTabWindow(ports, claims)
  const committed = await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey),
    reason: 'window-closed',
    quiesceTimeoutMs,
    ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {}),
    skipCloseWindows: true,
    closedItem,
    closedTabIds,
    closingFromWindowKey: windowKey
  })
  if (committed && !state.frozenForQuit) {
    state.rememberClosedWindow(claims, resolvedBounds, windowKey, closedTabIds)
  }
}

export async function runGuardedWindowClosing(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly bounds: WindowBoundsRect | null
  readonly quiesceTimeoutMs: number
  readonly enqueueMutation: (task: () => Promise<void>) => Promise<void>
}): Promise<void> {
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, enqueueMutation } = params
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
        skipQuiesce: false
      })
    )
  } finally {
    state.closingWindows.delete(windowKey)
  }
}
