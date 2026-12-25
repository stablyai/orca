import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimCause,
  ClaimRefusalCode,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { currentOwnerOfClaim } from './window-ownership-validation'
import { executeClaimMutationReconcile } from './window-ownership-reconcile-commit'
import type { WindowGroupOwnership } from './window-group-service'

export const workspacesOfClaims = (claims: readonly WindowClaim[]): WorkspaceIdentity[] => [
  ...new Set(
    claims.flatMap((claim) =>
      claim.kind === 'workspace' || claim.kind === 'group'
        ? [workspaceIdentityOf(claim.hostId, claim.workspaceKey)]
        : claim.kind === 'bot'
          ? [workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)]
          : []
    )
  )
]

export function validateTargetedRelease(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly items: readonly WindowClaim[]
  readonly expectedSourceWindowKey?: string
  readonly targetWindowKey: string
  readonly plan: ReturnType<WindowOwnershipState['planMutation']>
}): ClaimRefusalCode | null {
  const { state, ports, items, expectedSourceWindowKey, targetWindowKey, plan } = params
  if (
    targetWindowKey !== MAIN_WINDOW_KEY &&
    (!ports.windows.isLive(targetWindowKey) || state.closingWindows.has(targetWindowKey))
  ) {
    return 'target_failed'
  }
  if (items.length === 0) {
    return 'item_not_found'
  }
  for (const item of items) {
    if (item.kind === 'group' || isFloatingTerminalWindowClaim(item)) {
      return 'target_failed'
    }
    // One without a claim of its own is fine if it follows a released parent, as its landing shows.
    const owner = state.claimByItem.get(claimItemIdentity(item)) ?? currentOwnerOfClaim(state, item)
    if (owner === MAIN_WINDOW_KEY) {
      return 'target_failed'
    }
    if (expectedSourceWindowKey !== undefined && owner !== expectedSourceWindowKey) {
      return 'target_failed'
    }
    const landing =
      item.kind === 'project'
        ? MAIN_WINDOW_KEY
        : item.kind === 'bot'
          ? (plan.desired.get(workspaceIdentityOf(item.hostId, item.homeWorkspaceKey)) ??
            MAIN_WINDOW_KEY)
          : (plan.desired.get(workspaceIdentityOf(item.hostId, item.workspaceKey)) ??
            MAIN_WINDOW_KEY)
    if (landing !== targetWindowKey) {
      return 'target_failed'
    }
  }
  return null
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
  readonly cause?: ClaimCause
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
      const opened = await Promise.resolve(
        ports.windows.openMainWindow({ inBackground: params.cause === 'agent' })
      )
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
  return (
    await executeClaimMutationReconcile({
      state,
      ports,
      mutate: (current) => releaseWindowClaims(current, windowKey),
      reason: 'window-closed',
      beforeCommit,
      quiesceTimeoutMs,
      ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {}),
      skipCloseWindows: true
    })
  ).ok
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
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, enqueueMutation, groups } = params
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
        state,
        ports,
        windowKey,
        bounds,
        quiesceTimeoutMs,
        skipQuiesce: false,
        groups
      })
    })
    return transferred
  } finally {
    state.closingWindows.delete(windowKey)
  }
}
