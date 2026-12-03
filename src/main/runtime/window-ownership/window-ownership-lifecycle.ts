import {
  EMPTY_PROJECT_MEMBERSHIP_ROOTS,
  resolveProjectMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import {
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims,
  type ItemGoneEvent
} from '../../../shared/window-ownership/window-claim-mutations'
import type { RestoredWindowClaimRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  claimItemIdentity,
  cloneWindowClaim,
  type WindowClaim,
  type WindowClaims
} from '../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  diffWorkspaceOwners,
  hasProjectClaim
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
  if (missingKeys.length === 0) {
    return
  }
  let nextWindows: readonly WindowClaims[] = state.currentWindowClaims()
  const affectedKeys = new Set<string>()
  for (const key of missingKeys) {
    const released = releaseWindowClaims(nextWindows, key)
    nextWindows = released.windows
    affectedKeys.add(key)
    for (const affected of released.affectedWindowKeys) {
      affectedKeys.add(affected)
    }
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    nextWindows,
    windowsToClose: [],
    affectedWindowKeys: [...affectedKeys],
    reason: 'restore-failed',
    quiesceTimeoutMs,
    skipQuiesceForWindows: new Set(missingKeys)
  })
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
  const mutation = releaseWindowClaims(state.currentWindowClaims(), windowKey, item)
  if (mutation.affectedWindowKeys.length === 0) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    nextWindows: mutation.windows,
    windowsToClose: mutation.windowsToClose,
    affectedWindowKeys: mutation.affectedWindowKeys,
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
  const mutation = releaseWindowClaims(state.currentWindowClaims(), windowKey)
  await executeClaimMutationReconcile({
    state,
    ports,
    nextWindows: mutation.windows,
    windowsToClose: [],
    affectedWindowKeys: mutation.affectedWindowKeys,
    reason: 'window-closed',
    quiesceTimeoutMs,
    ...(skipQuiesce ? { skipQuiesceForWindows: new Set([windowKey]) } : {})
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
  const mutation = dropClaimsForItemGone(state.currentWindowClaims(), item)
  await executeClaimMutationReconcile({
    state,
    ports,
    nextWindows: mutation.windows,
    windowsToClose: mutation.windowsToClose,
    affectedWindowKeys: mutation.affectedWindowKeys,
    reason: 'item-gone',
    quiesceTimeoutMs
  })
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
  if (pruned.affectedWindowKeys.length === 0 && diff.changes.length === 0) {
    return
  }
  await executeClaimMutationReconcile({
    state,
    ports,
    nextWindows: pruned.windows,
    windowsToClose: pruned.windowsToClose,
    affectedWindowKeys: pruned.affectedWindowKeys,
    reason: 'reparent',
    quiesceTimeoutMs,
    precomputed: { roots, diff }
  })
}
