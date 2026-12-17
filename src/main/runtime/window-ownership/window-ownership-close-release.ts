import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import { releaseWindowClaimItems } from '../../../shared/window-ownership/window-claim-batch-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowBoundsRect } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'
import type { WindowGroupOwnership } from './window-group-service'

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
      if (claim.kind === 'group') {
        const wsOwner =
          state.applied.get(workspaceIdentityOf(claim.hostId, claim.workspaceKey)) ??
          MAIN_WINDOW_KEY
        if (wsOwner === MAIN_WINDOW_KEY) {
          return true
        }
        continue
      }
      const parentKey =
        parentWindowKeyOfClaim(claim, windows, roots, sourceWindowKey) ?? MAIN_WINDOW_KEY
      if (parentKey === MAIN_WINDOW_KEY) {
        return true
      }
    }
  }
  return false
}

export async function reopenMainWindowIfNeeded(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly releasedByWindow: ReadonlyMap<string, readonly WindowClaim[]>
  readonly targetReadyTimeoutMs: number
  readonly logLabel: string
}): Promise<boolean> {
  const { state, ports, releasedByWindow, targetReadyTimeoutMs, logLabel } = params
  if (
    state.frozenForQuit ||
    ports.windows.isReady(MAIN_WINDOW_KEY) ||
    !anyReleasedClaimReturnsToMain(state, ports, releasedByWindow)
  ) {
    return true
  }
  try {
    if (!ports.windows.isLive(MAIN_WINDOW_KEY)) {
      if (!ports.windows.openMainWindow) {
        return true
      }
      const opened = await Promise.resolve(ports.windows.openMainWindow())
      if (!opened) {
        return false
      }
    }
    return await ports.windows.waitUntilReady(MAIN_WINDOW_KEY, targetReadyTimeoutMs)
  } catch (error) {
    console.warn(`[window-ownership] Failed to reopen main window before ${logLabel}:`, error)
    return false
  }
}

function workspacesOfClaims(claims: readonly WindowClaim[]): WorkspaceIdentity[] {
  const workspaces: WorkspaceIdentity[] = []
  for (const claim of claims) {
    if (claim.kind === 'workspace' || claim.kind === 'group') {
      workspaces.push(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
    } else if (claim.kind === 'bot') {
      workspaces.push(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
    }
  }
  return [...new Set(workspaces)]
}

export async function runReleaseWindowClaims(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly item?: WindowClaim
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
  readonly groups?: WindowGroupOwnership
  readonly discardUnsavedBrowserPages?: boolean
}): Promise<boolean> {
  const { state, ports, windowKey, item, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  if (params.groups?.isTabWindow(windowKey)) {
    const tabClaims = state.claimsByWindow.get(windowKey) ?? []
    const mainReady = await reopenMainWindowIfNeeded({
      state,
      ports,
      releasedByWindow: new Map([[windowKey, tabClaims]]),
      targetReadyTimeoutMs,
      logLabel: 'tab release'
    })
    if (!mainReady) {
      if (ports.windows.isLive(windowKey)) {
        ports.windows.sendMoveFailed(windowKey, {
          workspaces: workspacesOfClaims(tabClaims),
          targetWindowKey: MAIN_WINDOW_KEY,
          reason: 'target_not_ready'
        })
      }
      return false
    }
    const { discardUnsavedBrowserPages: discard } = params
    return await params.groups.releaseNow(windowKey, item, 'release', false, undefined, discard)
  }
  const claims = state.claimsByWindow.get(windowKey)
  if (!claims || claims.length === 0) {
    return true
  }
  const preview = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (preview.affectedWindowKeys.length === 0) {
    return true
  }
  const closesWindow = preview.windowsToClose.includes(windowKey)
  const targetItemId = item ? claimItemIdentity(item) : null
  const releasedClaims =
    targetItemId === null || closesWindow
      ? claims
      : claims.filter((claim) => claimItemIdentity(claim) === targetItemId)
  // Reopen a closed main window whenever any released claim returns to main (toolbar or per-item, F1/F8).
  const mainReady = await reopenMainWindowIfNeeded({
    state,
    ports,
    releasedByWindow: new Map([[windowKey, releasedClaims]]),
    targetReadyTimeoutMs,
    logLabel: 'release'
  })
  if (!mainReady) {
    if (ports.windows.isLive(windowKey)) {
      ports.windows.sendMoveFailed(windowKey, {
        workspaces: workspacesOfClaims(releasedClaims),
        targetWindowKey: MAIN_WINDOW_KEY,
        reason: 'target_not_ready'
      })
    }
    return false
  }
  return await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey, item),
    reason: 'release',
    quiesceTimeoutMs,
    discardUnsavedBrowserPages: params.discardUnsavedBrowserPages,
    retry: { kind: 'release', windowKey, ...(item ? { item } : {}) }
  })
}

/** Atomically release matching claims across any secondary windows, reopening main if a closing window returns to it. */
export async function runReleaseWindowClaimItems(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly items: readonly WindowClaim[]
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
  readonly discardUnsavedBrowserPages?: boolean
}): Promise<boolean> {
  const { state, ports, items, quiesceTimeoutMs, targetReadyTimeoutMs } = params
  if (items.length === 0) {
    return true
  }
  const preview = releaseWindowClaimItems(state.currentWindowClaims(), items)
  if (preview.affectedWindowKeys.length === 0) {
    return true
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
  const mainReady = await reopenMainWindowIfNeeded({
    state,
    ports,
    releasedByWindow,
    targetReadyTimeoutMs,
    logLabel: 'batch release'
  })
  if (!mainReady) {
    for (const [sourceWindowKey, released] of releasedByWindow) {
      if (ports.windows.isLive(sourceWindowKey)) {
        ports.windows.sendMoveFailed(sourceWindowKey, {
          workspaces: workspacesOfClaims(released),
          targetWindowKey: MAIN_WINDOW_KEY,
          reason: 'target_not_ready'
        })
      }
    }
    return false
  }
  return await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaimItems(current, items),
    reason: 'release',
    quiesceTimeoutMs,
    discardUnsavedBrowserPages: params.discardUnsavedBrowserPages,
    retry: { kind: 'releaseItems', items }
  })
}

export async function runWindowClosedTransfer(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly bounds: WindowBoundsRect | null
  readonly quiesceTimeoutMs: number
  readonly skipQuiesce: boolean
  readonly beforeCommit?: () => boolean
  readonly groups?: WindowGroupOwnership
}): Promise<boolean> {
  const { state, ports, windowKey, quiesceTimeoutMs, skipQuiesce, beforeCommit, groups } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (state.frozenForQuit || !claims || claims.length === 0) {
    return true
  }
  if (beforeCommit && !beforeCommit()) {
    return false
  }
  if (groups?.isTabWindow(windowKey)) {
    return groups.releaseNow(windowKey, undefined, 'window-closed', skipQuiesce, beforeCommit)
  }
  return await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey),
    reason: 'window-closed',
    beforeCommit,
    quiesceTimeoutMs,
    ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {}),
    skipCloseWindows: true,
    retry: { kind: 'release', windowKey }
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
}): Promise<boolean> {
  const { state, windowKey, enqueueMutation } = params
  if (windowKey === MAIN_WINDOW_KEY || state.frozenForQuit) {
    return true
  }
  if (state.closingWindows.has(windowKey)) {
    return false
  }
  state.closingWindows.add(windowKey)
  let transferred = false
  try {
    await enqueueMutation(async () => {
      transferred = await runWindowClosedTransfer({
        ...params,
        skipQuiesce: false
      })
    })
    return transferred
  } finally {
    state.closingWindows.delete(windowKey)
  }
}
