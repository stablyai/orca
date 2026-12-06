import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import { releaseWindowClaimItems } from '../../../shared/window-ownership/window-claim-batch-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isNonFloatingWindowClaim,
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
  const claims = state.claimsByWindow.get(windowKey)
  const primary = claims?.[0]
  if (!claims || !primary) {
    return MAIN_WINDOW_KEY
  }
  const windows = state.currentWindowClaims()
  const roots = state.computeRootsForClaims(ports, windows)
  const nonFloating = claims.filter(isNonFloatingWindowClaim)
  if (nonFloating.length === 0) {
    return parentWindowKeyOfClaim(primary, windows, roots, windowKey) ?? MAIN_WINDOW_KEY
  }
  for (const claim of nonFloating) {
    const parentKey = parentWindowKeyOfClaim(claim, windows, roots, windowKey) ?? MAIN_WINDOW_KEY
    if (parentKey === MAIN_WINDOW_KEY) {
      return MAIN_WINDOW_KEY
    }
  }
  return parentWindowKeyOfClaim(nonFloating[0]!, windows, roots, windowKey) ?? MAIN_WINDOW_KEY
}

function anyReleasedClaimReturnsToMain(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  releasedByWindow: ReadonlyMap<string, readonly WindowClaim[]>
): boolean {
  if (releasedByWindow.size === 0) {
    return false
  }
  const windows = state.currentWindowClaims()
  const roots = state.computeRootsForClaims(ports, windows)
  for (const [sourceWindowKey, claims] of releasedByWindow) {
    const nonFloating = claims.filter(isNonFloatingWindowClaim)
    if (nonFloating.length === 0) {
      if (claims.length > 0) {
        return true
      }
      continue
    }
    for (const claim of nonFloating) {
      const parentKey =
        parentWindowKeyOfClaim(claim, windows, roots, sourceWindowKey) ?? MAIN_WINDOW_KEY
      if (parentKey === MAIN_WINDOW_KEY) {
        return true
      }
    }
  }
  return false
}

async function reopenMainWindowIfNeeded(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly releasedByWindow: ReadonlyMap<string, readonly WindowClaim[]>
  readonly targetReadyTimeoutMs: number
  readonly logLabel: string
}): Promise<void> {
  const { state, ports, releasedByWindow, targetReadyTimeoutMs, logLabel } = params
  if (
    state.frozenForQuit ||
    ports.windows.isLive(MAIN_WINDOW_KEY) ||
    !ports.windows.openMainWindow ||
    !anyReleasedClaimReturnsToMain(state, ports, releasedByWindow)
  ) {
    return
  }
  try {
    const opened = await Promise.resolve(ports.windows.openMainWindow())
    if (opened) {
      await ports.windows.waitUntilReady(MAIN_WINDOW_KEY, targetReadyTimeoutMs)
    }
  } catch (error) {
    console.warn(`[window-ownership] Failed to reopen main window before ${logLabel}:`, error)
  }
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
  const targetItemId = item ? claimItemIdentity(item) : null
  const releasedClaims =
    targetItemId === null || closesWindow
      ? claims
      : claims.filter((claim) => claimItemIdentity(claim) === targetItemId)
  // Reopen a closed main window whenever any released claim returns to main (toolbar or per-item, F1/F8).
  await reopenMainWindowIfNeeded({
    state,
    ports,
    releasedByWindow: new Map([[windowKey, releasedClaims]]),
    targetReadyTimeoutMs,
    logLabel: 'release'
  })
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey, item),
    reason: 'release',
    quiesceTimeoutMs
  })
}

/** Atomically release matching claims across any secondary windows, reopening main if a closing window returns to it. */
export async function runReleaseWindowClaimItems(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly items: readonly WindowClaim[]
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
}): Promise<void> {
  const { state, ports, items, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  if (items.length === 0) {
    return
  }
  const preview = releaseWindowClaimItems(state.currentWindowClaims(), items)
  if (preview.affectedWindowKeys.length === 0) {
    return
  }
  const itemIds = new Set(items.map((claim) => claimItemIdentity(claim)))
  const closingSet = new Set(preview.windowsToClose)
  const releasedByWindow = new Map<string, readonly WindowClaim[]>()
  for (const windowKey of preview.affectedWindowKeys) {
    const claims = state.claimsByWindow.get(windowKey)
    if (!claims || claims.length === 0) {
      continue
    }
    const released = closingSet.has(windowKey)
      ? claims
      : claims.filter((claim) => itemIds.has(claimItemIdentity(claim)))
    if (released.length > 0) {
      releasedByWindow.set(windowKey, released)
    }
  }
  await reopenMainWindowIfNeeded({
    state,
    ports,
    releasedByWindow,
    targetReadyTimeoutMs,
    logLabel: 'batch release'
  })
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaimItems(current, items),
    reason: 'release',
    quiesceTimeoutMs
  })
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
  const { state, ports, windowKey, quiesceTimeoutMs, skipQuiesce } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (state.frozenForQuit || !claims || claims.length === 0) {
    return
  }
  // §6.2: a tab window's tabs go back to the workspace's owner.
  if (params.groups?.isTabWindow(windowKey)) {
    await params.groups.releaseNow(windowKey, undefined, 'window-closed', skipQuiesce)
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey),
    reason: 'window-closed',
    quiesceTimeoutMs,
    ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {}),
    skipCloseWindows: true
  })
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
