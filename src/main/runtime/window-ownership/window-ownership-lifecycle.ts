import { splitWorktreeId } from '#shared/worktree/id'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import {
  dropAllBotClaims,
  dropClaimsForItemGone,
  pruneStaleClaimsForRows,
  releaseWindowClaims,
  type ItemGoneEvent
} from '#shared/window-ownership/window-claim-mutations'
import {
  isWindowClaimRestorable,
  type RestoreCatalogSnapshot,
  type RestoredWindowClaimRecord
} from '#shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  cloneWindowClaim,
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import { diffWorkspaceOwners } from '#shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'
import { planWindowMembership } from './window-ownership-membership'
import { normalizeMembershipInput } from './window-ownership-validation'
import { groupOwnersOfClaims, ptyHolderMoves } from './window-group-ownership'
import type { WindowGroupOwnership } from './window-group-service'

export function applyRestoreReserveToState(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  restorable: readonly RestoredWindowClaimRecord[],
  catalog: RestoreCatalogSnapshot,
  owners?: Readonly<Record<string, string>>
): void {
  const windowClaims: WindowClaims[] = []
  state.claimsByWindow.clear()
  state.claimByItem.clear()
  state.viewsByWindow.clear()
  state.applied.clear()
  state.reservedOwners.clear()
  state.claimByWorkspace.clear()
  state.appliedGroups.clear()
  state.windowNumberByKey.clear()
  state.parentWindowKeyByWindow.clear()
  state.nesting = {}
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
    if (owners) {
      state.publishStateChanged(ports)
    } else {
      state.syncHasClaims()
    }
    return
  }
  for (const [raw, key] of Object.entries(owners ?? {})) {
    const identity = parseWorktreeHostIdentity(raw)
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(raw)
    if (
      identity &&
      hostId &&
      state.claimsByWindow.has(key) &&
      isWindowClaimRestorable(
        { kind: 'workspace', hostId, workspaceKey: getWorktreeIdFromHostIdentity(raw) },
        catalog
      )
    ) {
      state.reservedOwners.set(identity, key)
    }
  }
  const { membershipInput } = normalizeMembershipInput(ports.catalog.getMembershipInput())
  const plan = planWindowMembership(windowClaims, membershipInput, state)
  state.applied = plan.desired
  state.rememberAppliedClaims(plan)
  state.syncParentWindowKeys(plan.roots)
  // Reserve claimed groups too, so the owner never draws or attaches a claimed tab.
  state.appliedGroups = groupOwnersOfClaims(windowClaims)
  if (owners) {
    // The backend can bind retained terminals before their saved tab windows reconnect.
    for (const { ptyId, to } of ptyHolderMoves(
      state,
      state.readWorkspace,
      state.appliedGroups.keys()
    )) {
      state.holderByPty.set(ptyId, to)
      ports.ptys.bindPtyToWindow(ptyId, to)
    }
  }
  // A server's first list after a start can lack the workspace.
  state.awaitingHostLayout.clear()
  for (const ws of state.appliedGroups.keys()) {
    if (parseExecutionHostId(getExecutionHostIdFromWorktreeHostIdentity(ws))?.kind === 'runtime') {
      state.awaitingHostLayout.add(ws)
    }
  }
  state.publishStateChanged(ports)
  // A backend may already have subscribers when saved windows arrive from the desktop.
  if (state.appliedGroups.size) {
    ports.layout.publishOwnerChange([...state.appliedGroups.keys()])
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
  state.publishStateChanged(ports)
  return immediate.length
}

/**
 * Synchronous fast-path: newly created workspaces in a live popped-out project that have no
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
  const plan = planWindowMembership(pruned.windows, membershipInput, state)
  const diff = diffWorkspaceOwners(state.applied, plan.desired)
  const committedCount = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  state.rememberAppliedClaims(plan, diff)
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
}): Promise<boolean> {
  const { state, ports, quiesceTimeoutMs, registeredWindowKeys } = params
  // Only the backend gets another finish request with the desktop's live window list.
  if (!state.frozenForQuit || !registeredWindowKeys) {
    state.restoredRecordsByKey.clear()
  }
  if (state.frozenForQuit) {
    return false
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
  // Reconcile restored project windows whose rows arrived before they opened.
  await runMembershipReconcile({ state, ports, quiesceTimeoutMs })
  // Claims on groups the read layout no longer has drop.
  params.groups?.noteLayoutCommitted()
  return true
}

export async function runItemGoneMutation(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly item: ItemGoneEvent
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, item, quiesceTimeoutMs } = params
  if (item.kind === 'workspace') {
    state.reservedOwners.delete(workspaceIdentityOf(item.hostId, item.workspaceKey))
  } else if (item.kind === 'project') {
    for (const ws of state.reservedOwners.keys()) {
      if (
        getExecutionHostIdFromWorktreeHostIdentity(ws) === item.hostId &&
        splitWorktreeId(getWorktreeIdFromHostIdentity(ws))?.repoId === item.repoId
      ) {
        state.reservedOwners.delete(ws)
      }
    }
  }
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
    // Pending startup restore windows are not yet open; finishRestore drops any that never open.
    if (
      !state.restoredRecordsByKey.has(windowKey) &&
      !registered.has(windowKey) &&
      !ports.windows.isLive(windowKey)
    ) {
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
  const plan = planWindowMembership(pruned.windows, membershipInput, state)
  const parentChanged = state.syncParentWindowKeys(plan.roots)
  const diff = diffWorkspaceOwners(state.applied, plan.desired)
  // Commit brand-new PTY-less workspaces in a live popped-out project synchronously without quiesce.
  const committedImmediate = commitImmediateNewProjectWorkspaces(state, ports, diff.changes)
  state.rememberAppliedClaims(plan, diff)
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
      state.publishStateChanged(ports)
    }
    return
  }
  const committed = await executeClaimMutationReconcile({
    state,
    ports,
    mutate: (current) => {
      const latestRows = normalizeMembershipInput(ports.catalog.getMembershipInput()).rows
      return pruneStaleClaimsForRows(current, latestRows)
    },
    reason: 'reparent',
    quiesceTimeoutMs
  })
  if (!committed.ok && parentChanged) {
    state.publishStateChanged(ports)
  }
}
