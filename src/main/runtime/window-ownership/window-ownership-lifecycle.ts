import { resolveProjectMembershipRoots } from '../../../shared/window-ownership/project-membership-roots'
import {
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims,
  type ItemGoneEvent
} from '../../../shared/window-ownership/window-claim-mutations'
import type { RestoredWindowClaimRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  cloneWindowClaim,
  hasProjectClaim,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  EMPTY_PROJECT_MEMBERSHIP_ROOTS,
  desiredOwners,
  diffWorkspaceOwners
} from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowBoundsRect } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'
import { normalizeMembershipInput } from './window-ownership-validation'

export function applyRestoreReserveToState(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  restorable: readonly RestoredWindowClaimRecord[]
): void {
  const windowClaims: WindowClaims[] = []
  state.claimsByWindow.clear()
  state.claimByItem.clear()
  state.viewsByWindow.clear()
  state.applied.clear()
  for (const record of restorable) {
    const claims = record.payload.claims.map(cloneWindowClaim)
    state.claimsByWindow.set(record.windowKey, claims)
    state.viewsByWindow.set(record.windowKey, record.payload.view)
    for (const claim of claims) {
      state.claimByItem.set(claimItemIdentity(claim), record.windowKey)
    }
    windowClaims.push({ windowKey: record.windowKey, claims })
  }
  if (windowClaims.length === 0) {
    state.syncHasClaims()
    return
  }
  const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const roots = hasProjectClaim(windowClaims)
    ? resolveProjectMembershipRoots(membershipInput)
    : EMPTY_PROJECT_MEMBERSHIP_ROOTS
  state.applied = desiredOwners(windowClaims, rows, roots)
  state.syncHasClaims()
}

function commitImmediateNewProjectWorkspaces(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  changes: readonly {
    readonly workspace: WorkspaceIdentity
    readonly fromWindowKey: string
    readonly toWindowKey: string
  }[]
): number {
  const immediate: { workspace: WorkspaceIdentity; toWindowKey: string }[] = []
  for (const change of changes) {
    if (
      change.fromWindowKey === MAIN_WINDOW_KEY &&
      change.toWindowKey !== MAIN_WINDOW_KEY &&
      !state.applied.has(change.workspace) &&
      !state.isTransferring(change.workspace) &&
      (state.ptysByWorkspace.get(change.workspace)?.size ?? 0) === 0 &&
      ports.windows.isLive(change.toWindowKey)
    ) {
      immediate.push({ workspace: change.workspace, toWindowKey: change.toWindowKey })
    }
  }
  if (immediate.length === 0) {
    return 0
  }
  for (const item of immediate) {
    state.applied.set(item.workspace, item.toWindowKey)
  }
  ports.layout.publishOwnerChange(immediate.map((item) => item.workspace))
  ports.windows.broadcastChanged(state.claimsSnapshot())
  return immediate.length
}

/**
 * Synchronous fast-path (F8): newly created workspaces in a live popped-out project that have no
 * prior `applied` owner and no bound PTYs commit immediately without a main-window quiesce await.
 * Returns true if any non-immediate changes or stale claims still need async reconciliation.
 */
export function reconcileNewProjectWorkspacesSync(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): boolean {
  if (state.claimsByWindow.size === 0 || !state.hasProjectClaims()) {
    return false
  }
  const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const pruned = pruneStaleClaimsForRows(state.currentWindowClaims(), rows)
  const roots = hasProjectClaim(pruned.windows)
    ? resolveProjectMembershipRoots(membershipInput)
    : EMPTY_PROJECT_MEMBERSHIP_ROOTS
  const diff = diffWorkspaceOwners(state.applied, desiredOwners(pruned.windows, rows, roots))
  const committedCount = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  const hasRemainingLiveChange =
    diff.changes.length > committedCount &&
    diff.changes.some(
      (c) =>
        (c.toWindowKey === MAIN_WINDOW_KEY || ports.windows.isLive(c.toWindowKey)) &&
        state.applied.get(c.workspace) !== c.toWindowKey
    )
  return pruned.affectedWindowKeys.length > 0 || hasRemainingLiveChange
}

export async function runFinishRestore(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
  readonly registeredWindowKeys?: ReadonlySet<string>
}): Promise<void> {
  const { state, ports, quiesceTimeoutMs, registeredWindowKeys } = params
  state.restoredRecordsByKey.clear()
  if (state.frozenForQuit) {
    return
  }
  const registered = registeredWindowKeys ?? new Set(ports.windows.listRegisteredWindowKeys())
  const missingKeys: string[] = []
  for (const windowKey of state.claimsByWindow.keys()) {
    if (!registered.has(windowKey) && !ports.windows.isLive(windowKey)) {
      missingKeys.push(windowKey)
    }
  }
  if (missingKeys.length > 0) {
    await executeClaimMutationReconcile({
      state,
      ports,
      mutate: (current) => {
        let nextWindows: readonly WindowClaims[] = current
        const affectedKeys = new Set<string>()
        for (const key of missingKeys) {
          const released = releaseWindowClaims(nextWindows, key)
          nextWindows = released.windows
          affectedKeys.add(key)
          for (const affected of released.affectedWindowKeys) {
            affectedKeys.add(affected)
          }
        }
        return {
          windows: nextWindows,
          windowsToClose: [],
          affectedWindowKeys: [...affectedKeys]
        }
      },
      reason: 'restore-failed',
      quiesceTimeoutMs,
      skipQuiesceForWindows: new Set(missingKeys),
      skipCloseWindows: true
    })
  }
  // Reconcile restored project windows whose rows arrived before they opened (F2).
  await runMembershipReconcile({ state, ports, quiesceTimeoutMs })
}

export async function runReleaseWindowClaims(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly windowKey: string
  readonly item?: WindowClaim
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, windowKey, item, quiesceTimeoutMs } = params
  if (!state.claimsByWindow.has(windowKey)) {
    return
  }
  const preview = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (preview.affectedWindowKeys.length === 0) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => releaseWindowClaims(current, windowKey, item),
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
}): Promise<void> {
  const { state, ports, windowKey, bounds, quiesceTimeoutMs, skipQuiesce } = params
  const claims = state.claimsByWindow.get(windowKey)
  if (state.frozenForQuit || !claims || claims.length === 0) {
    return
  }
  state.rememberClosedWindow(
    claims,
    skipQuiesce ? bounds : (bounds ?? ports.windows.getBounds(windowKey))
  )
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

export async function runItemGoneMutation(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly item: ItemGoneEvent
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, item, quiesceTimeoutMs } = params
  if (state.claimsByWindow.size === 0) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => dropClaimsForItemGone(current, item),
    reason: 'item-gone',
    quiesceTimeoutMs
  })
}

export function syncWindowPtyHolders(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): void {
  for (const [ws, ptyIds] of state.ptysByWorkspace) {
    if ((state.applied.get(ws) ?? MAIN_WINDOW_KEY) !== windowKey) {
      continue
    }
    for (const ptyId of ptyIds) {
      ports.ptys.bindPtyToWindow(ptyId, windowKey)
    }
  }
}

export function listDeadClaimedWindowKeys(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): string[] {
  const registered = new Set(ports.windows.listRegisteredWindowKeys())
  const dead: string[] = []
  for (const windowKey of state.claimsByWindow.keys()) {
    if (!registered.has(windowKey) && !ports.windows.isLive(windowKey)) {
      dead.push(windowKey)
    }
  }
  return dead
}

export async function runMembershipReconcile(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, quiesceTimeoutMs } = params
  if (state.claimsByWindow.size === 0) {
    return
  }
  const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const pruned = pruneStaleClaimsForRows(state.currentWindowClaims(), rows)
  const roots = hasProjectClaim(pruned.windows)
    ? resolveProjectMembershipRoots(membershipInput)
    : EMPTY_PROJECT_MEMBERSHIP_ROOTS
  const diff = diffWorkspaceOwners(state.applied, desiredOwners(pruned.windows, rows, roots))
  // Commit brand-new PTY-less workspaces in a live popped-out project synchronously without quiesce (F8/R3).
  const committedImmediate = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  const hasRemainingLiveChange =
    diff.changes.length > committedImmediate &&
    diff.changes.some(
      (c) =>
        (c.toWindowKey === MAIN_WINDOW_KEY || ports.windows.isLive(c.toWindowKey)) &&
        state.applied.get(c.workspace) !== c.toWindowKey
    )
  if (pruned.affectedWindowKeys.length === 0 && !hasRemainingLiveChange) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => {
      const latestRows = normalizeMembershipInput(ports.catalog.getMembershipInput()).rows
      return pruneStaleClaimsForRows(current, latestRows)
    },
    reason: 'reparent',
    quiesceTimeoutMs
  })
}
