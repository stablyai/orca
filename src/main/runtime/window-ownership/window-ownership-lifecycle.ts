import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import {
  dropAllBotClaims,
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
  hasMembershipClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  diffWorkspaceOwners
} from '../../../shared/window-ownership/window-owner-resolution'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'
import { normalizeMembershipInput } from './window-ownership-validation'
import { groupOwnersOfClaims } from './window-group-ownership'
import type { WindowGroupOwnership } from './window-group-service'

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
  state.appliedGroups.clear()
  state.windowNumberByKey.clear()
  state.parentWindowKeyByWindow.clear()
  for (const record of restorable) {
    const claims = record.payload.claims.map(cloneWindowClaim)
    state.claimsByWindow.set(record.windowKey, claims)
    state.assignWindowNumber(record.windowKey)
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
  const roots = hasMembershipClaim(windowClaims)
    ? resolveWindowClaimMembershipRoots(membershipInput, windowClaims)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  state.syncParentWindowKeys(roots)
  state.applied = desiredOwners(windowClaims, rows, roots)
  // §8 step 2: reserve claimed groups too, so the owner never draws or attaches a claimed tab.
  state.appliedGroups = groupOwnersOfClaims(windowClaims)
  state.syncHasClaims()
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    ports.windows.broadcastChanged(state.claimsSnapshot())
  }
}

/** Recompute restored project/bot membership ownership once initial worktree rows arrive (F2/N2). */
export function refreshRestoreMembershipToState(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts
): void {
  const windowClaims = state.currentWindowClaims()
  if (windowClaims.length === 0) {
    return
  }
  const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const roots = hasMembershipClaim(windowClaims)
    ? resolveWindowClaimMembershipRoots(membershipInput, windowClaims)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  state.syncParentWindowKeys(roots)
  state.applied = desiredOwners(windowClaims, rows, roots)
  state.syncHasClaims()
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    ports.windows.broadcastChanged(state.claimsSnapshot())
  }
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
      !state.closingWindows.has(change.toWindowKey) &&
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
  if (state.claimsByWindow.size === 0 || !state.hasMembershipClaims()) {
    return false
  }
  const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const pruned = pruneStaleClaimsForRows(state.currentWindowClaims(), rows)
  const roots = hasMembershipClaim(pruned.windows)
    ? resolveWindowClaimMembershipRoots(membershipInput, pruned.windows)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const diff = diffWorkspaceOwners(state.applied, desiredOwners(pruned.windows, rows, roots))
  const committedCount = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  const hasRemainingLiveChange =
    diff.changes.length > committedCount &&
    diff.changes.some(
      (c) =>
        (c.toWindowKey === MAIN_WINDOW_KEY ||
          (ports.windows.isLive(c.toWindowKey) && !state.closingWindows.has(c.toWindowKey))) &&
        state.applied.get(c.workspace) !== c.toWindowKey
    )
  return pruned.affectedWindowKeys.length > 0 || hasRemainingLiveChange
}

export async function runFinishRestore(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
  readonly registeredWindowKeys?: ReadonlySet<string>
  readonly groups?: WindowGroupOwnership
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
  // §8 step 3: claims on groups the read layout no longer has drop.
  params.groups?.noteLayoutCommitted()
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

export async function runDropAllBotClaimsMutation(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, quiesceTimeoutMs } = params
  if (!state.hasBotClaims()) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => dropAllBotClaims(current),
    reason: 'item-gone',
    quiesceTimeoutMs
  })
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
  const roots = hasMembershipClaim(pruned.windows)
    ? resolveWindowClaimMembershipRoots(membershipInput, pruned.windows)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const parentChanged = state.syncParentWindowKeys(roots)
  const diff = diffWorkspaceOwners(state.applied, desiredOwners(pruned.windows, rows, roots))
  // Commit brand-new PTY-less workspaces in a live popped-out project synchronously without quiesce (F8/R3).
  const committedImmediate = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  const hasRemainingLiveChange =
    diff.changes.length > committedImmediate &&
    diff.changes.some(
      (c) =>
        (c.toWindowKey === MAIN_WINDOW_KEY ||
          (ports.windows.isLive(c.toWindowKey) && !state.closingWindows.has(c.toWindowKey))) &&
        state.applied.get(c.workspace) !== c.toWindowKey
    )
  if (pruned.affectedWindowKeys.length === 0 && !hasRemainingLiveChange) {
    if (parentChanged && committedImmediate === 0) {
      ports.windows.broadcastChanged(state.claimsSnapshot())
    }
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
