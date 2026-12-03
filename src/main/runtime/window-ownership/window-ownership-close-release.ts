import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ReopenLastClosedWindowResult,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile, executeWindowClaim } from './window-ownership-transfer'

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

export async function runFocusWindowOrReopenMain(
  ports: WindowOwnershipPorts,
  windowKey: string
): Promise<boolean> {
  if (ports.windows.isLive(windowKey)) {
    return ports.windows.focusWindow(windowKey, 'focus')
  }
  if (windowKey === MAIN_WINDOW_KEY && ports.windows.openMainWindow) {
    const opened = await Promise.resolve(ports.windows.openMainWindow())
    if (!opened) {
      return false
    }
    return ports.windows.isLive(MAIN_WINDOW_KEY)
      ? ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
      : true
  }
  return false
}

export async function executeReopenLastClosedWindow(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
}): Promise<ReopenLastClosedWindowResult> {
  const { state, ports, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  const record = state.lastClosedWindow
  state.lastClosedWindow = null
  const primary = record?.claims[0]
  if (!record || !primary) {
    return { ok: false, code: 'none' }
  }
  const result = await executeWindowClaim({
    state,
    ports,
    item: primary,
    target: 'new-window',
    opts: { cause: 'user', bounds: record.bounds },
    targetReadyTimeoutMs,
    quiesceTimeoutMs
  })
  if (!result.ok && result.code === 'busy' && !state.lastClosedWindow) {
    state.lastClosedWindow = record
  }
  return result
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
  if (committed && closesWindow && !state.frozenForQuit) {
    state.rememberClosedWindow(claims, boundsBeforeClose)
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
  if (committed && !state.frozenForQuit) {
    state.rememberClosedWindow(claims, resolvedBounds)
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
