import type { WindowClaimMutationResult } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  WorkspaceOwnerChange,
  WorkspaceOwnerDiff,
  WorkspaceOwnerTransferBatch
} from '../../../shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import { sendOwnershipMovedNotices } from './window-ownership-commit-notices'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  groupOwnersOfClaims,
  isPtyInClaimedGroup,
  ownerOfTab,
  ptyHolderMoves,
  workspacesWithGroupChanges,
  type WorkspaceLayoutReader
} from './window-group-ownership'

export function layoutReaderOf(ports: WindowOwnershipPorts): WorkspaceLayoutReader {
  return (ws) => ports.layout.readWorkspace?.(ws)
}

export type CommitMutationFn = (
  currentWindows: readonly WindowClaims[]
) => WindowClaimMutationResult

function buildTransferBatches(
  changes: readonly WorkspaceOwnerChange[]
): WorkspaceOwnerTransferBatch[] {
  const byEdge = new Map<string, { from: string; to: string; workspaces: WorkspaceIdentity[] }>()
  for (const change of changes) {
    const edgeKey = `${change.fromWindowKey}\0${change.toWindowKey}`
    const existing = byEdge.get(edgeKey)
    if (existing) {
      existing.workspaces.push(change.workspace)
    } else {
      byEdge.set(edgeKey, {
        from: change.fromWindowKey,
        to: change.toWindowKey,
        workspaces: [change.workspace]
      })
    }
  }
  return [...byEdge.values()].map((edge) => ({
    fromWindowKey: edge.from,
    toWindowKey: edge.to,
    workspaces: edge.workspaces
  }))
}

/** Flush held input to each PTY's current owner so aborted or skipped transfers never drop keys (F5). */
export function deliverHeldInputToCurrentOwners(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  heldInputByPty: ReadonlyMap<string, string>,
  alreadyDelivered?: Set<string>
): void {
  for (const [ptyId, heldInput] of heldInputByPty) {
    if (!heldInput || alreadyDelivered?.has(ptyId)) {
      continue
    }
    const ws = state.workspaceByPty.get(ptyId)
    if (!ws) {
      continue
    }
    const owner = ownerOfTab(state, layoutReaderOf(ports), ws, state.tabByPty.get(ptyId))
    if (ports.ptys.movePtyToWindow(ptyId, owner, heldInput)) {
      state.holderByPty.set(ptyId, owner)
    }
    alreadyDelivered?.add(ptyId)
  }
}

export async function quiesceAffectedSources(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly diff: WorkspaceOwnerDiff
  readonly transferId: string
  readonly quiesceTimeoutMs: number
  readonly skipWindows?: ReadonlySet<string>
}): Promise<{
  readonly heldInputByPty: Map<string, string>
  readonly quiescedWorkspacesBySource: Map<string, WorkspaceIdentity[]>
}> {
  const { state, ports, diff, transferId, quiesceTimeoutMs, skipWindows } = params
  const workspacesBySource = new Map<string, WorkspaceIdentity[]>()
  for (const change of diff.changes) {
    // Only quiesce changes whose target can actually receive them now.
    if (change.toWindowKey !== MAIN_WINDOW_KEY && !ports.windows.isLive(change.toWindowKey)) {
      continue
    }
    if (skipWindows?.has(change.fromWindowKey) || !ports.windows.isLive(change.fromWindowKey)) {
      continue
    }
    const list = workspacesBySource.get(change.fromWindowKey)
    if (list) {
      if (!list.includes(change.workspace)) {
        list.push(change.workspace)
      }
    } else {
      workspacesBySource.set(change.fromWindowKey, [change.workspace])
    }
  }
  const heldInputByPty = new Map<string, string>()
  if (workspacesBySource.size === 0) {
    return { heldInputByPty, quiescedWorkspacesBySource: workspacesBySource }
  }
  await Promise.all(
    [...workspacesBySource.entries()].map(async ([sourceWindowKey, workspaces]) => {
      try {
        const response = await ports.windows.requestRelease(
          sourceWindowKey,
          { transferId, workspaces },
          quiesceTimeoutMs
        )
        if (!response) {
          if (!state.quiesceTimeoutLogged) {
            state.quiesceTimeoutLogged = true
            console.warn(
              `[window-ownership] quiesce release timed out for window "${sourceWindowKey}"; committing anyway`
            )
          }
          return
        }
        const allowedWorkspaces = new Set(workspaces)
        for (const [ptyId, text] of Object.entries(response.heldInput)) {
          if (text.length === 0) {
            continue
          }
          // Only accept held input for PTYs bound to the workspaces requested in this release (R5).
          const ptyWorkspace = state.workspaceByPty.get(ptyId)
          if (!ptyWorkspace || !allowedWorkspaces.has(ptyWorkspace)) {
            continue
          }
          heldInputByPty.set(ptyId, (heldInputByPty.get(ptyId) ?? '') + text)
        }
      } catch {
        // A crashed/disposing source window skips quiesce cleanly.
      }
    })
  )
  return { heldInputByPty, quiescedWorkspacesBySource: workspacesBySource }
}

export type CommitOwnershipTransferResult =
  | { readonly ok: true; readonly appliedChanges: readonly WorkspaceOwnerChange[] }
  | { readonly ok: false; readonly code: 'target_failed' | 'commit_failed' }
  | {
      readonly ok: false
      readonly code: 'needs_quiesce'
      readonly unquiescedChanges: readonly WorkspaceOwnerChange[]
    }

/**
 * Step 3 (§4.3): re-applies `mutate` against the live claims table and commits in one synchronous
 * turn with zero awaits, so overlapping transfers cannot overwrite one another (F1).
 */
export function commitOwnershipTransferSync(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly mutate: CommitMutationFn
  readonly heldInputByPty: ReadonlyMap<string, string>
  readonly deliveredHeldPtys?: Set<string>
  readonly reason: TransferReason
  readonly requiredLiveTargetWindowKey?: string
  readonly resolveTargetView?: (
    diff: WorkspaceOwnerDiff
  ) => { readonly windowKey: string; readonly view: WindowOwnershipView } | undefined
  readonly skipCloseWindows?: boolean
  readonly closedItem?: WindowClaim
  readonly closingFromWindowKey?: string
  readonly quiescedWorkspacesBySource?: ReadonlyMap<string, ReadonlySet<WorkspaceIdentity>>
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly allowReQuiesce?: boolean
  /** Set when running inside a layout write (§6.1): that write publishes the frame. */
  readonly insideLayoutWrite?: boolean
  /** Re-resolve holders of these workspaces even when no claim changed (a layout command moved tabs across owners). */
  readonly forceHolderSync?: readonly WorkspaceIdentity[]
}): CommitOwnershipTransferResult {
  const { state, ports } = params
  const deliveredHeldPtys = params.deliveredHeldPtys ?? new Set<string>()
  if (
    params.requiredLiveTargetWindowKey &&
    params.requiredLiveTargetWindowKey !== MAIN_WINDOW_KEY &&
    !ports.windows.isLive(params.requiredLiveTargetWindowKey)
  ) {
    deliverHeldInputToCurrentOwners(state, ports, params.heldInputByPty, deliveredHeldPtys)
    return { ok: false, code: 'target_failed' }
  }

  // Re-compute next claims and diff synchronously against the live table (F1).
  const mutation = params.mutate(state.currentWindowClaims())
  const plan = state.planMutation(ports, mutation.windows)
  // Per-batch live check (F1/F2): skip changes targeting not-yet-open or closing windows instead of failing unrelated batches.
  const applicableChanges = plan.diff.changes.filter(
    (change) =>
      change.toWindowKey === MAIN_WINDOW_KEY ||
      (ports.windows.isLive(change.toWindowKey) && !state.closingWindows.has(change.toWindowKey))
  )
  // If re-planning exposed a newly-affected live source, quiesce it before committing (R4).
  if (params.allowReQuiesce && params.quiescedWorkspacesBySource) {
    const unquiescedChanges = applicableChanges.filter((change) => {
      if (
        params.skipQuiesceForWindows?.has(change.fromWindowKey) ||
        !ports.windows.isLive(change.fromWindowKey)
      ) {
        return false
      }
      return !params.quiescedWorkspacesBySource?.get(change.fromWindowKey)?.has(change.workspace)
    })
    if (unquiescedChanges.length > 0) {
      return { ok: false, code: 'needs_quiesce', unquiescedChanges }
    }
  }
  const applicableBatches = buildTransferBatches(applicableChanges)
  const applicableDiff: WorkspaceOwnerDiff = {
    changes: applicableChanges,
    batches: applicableBatches
  }
  const windowsToClose = params.skipCloseWindows ? [] : mutation.windowsToClose
  if (
    mutation.affectedWindowKeys.length === 0 &&
    applicableChanges.length === 0 &&
    windowsToClose.length === 0 &&
    !params.forceHolderSync
  ) {
    deliverHeldInputToCurrentOwners(state, ports, params.heldInputByPty, deliveredHeldPtys)
    return { ok: true, appliedChanges: [] }
  }

  // Snapshot previous state for synchronous rollback if any PTY holder move fails.
  const prevClaimsByWindow = new Map<string, WindowClaim[]>()
  for (const [key, list] of state.claimsByWindow) {
    prevClaimsByWindow.set(key, list.map(cloneWindowClaim))
  }
  const prevClaimByItem = new Map(state.claimByItem)
  const prevApplied = new Map(state.applied)
  const prevAppliedGroups = state.appliedGroups
  const prevHolders = new Map(state.holderByPty)
  const prevViews = new Map(state.viewsByWindow)
  const prevWindowNumbers = new Map(state.windowNumberByKey)
  const prevParentWindows = new Map(state.parentWindowKeyByWindow)

  // 1. Update claims, index, applied owners, parent nesting, and views.
  state.replaceClaimsTable(mutation.windows)
  state.appliedGroups = groupOwnersOfClaims(mutation.windows)
  const groupChanged = workspacesWithGroupChanges(prevAppliedGroups, state.appliedGroups)
  state.syncParentWindowKeys(plan.roots)
  for (const change of applicableChanges) {
    if (change.toWindowKey === MAIN_WINDOW_KEY) {
      state.applied.delete(change.workspace)
    } else {
      state.applied.set(change.workspace, change.toWindowKey)
    }
  }
  const targetViewUpdate = params.resolveTargetView?.(applicableDiff)
  if (targetViewUpdate) {
    state.viewsByWindow.set(targetViewUpdate.windowKey, targetViewUpdate.view)
  }
  for (const closingKey of windowsToClose) {
    state.viewsByWindow.delete(closingKey)
  }

  // 2 & 3. Move PTY holders (attach-before-detach) and pass heldInput.
  const read = layoutReaderOf(ports)
  const ptyMoves: { ptyId: string; from: string; to: string }[] = []
  for (const change of applicableChanges) {
    for (const ptyId of state.ptysByWorkspace.get(change.workspace) ?? []) {
      // A tab window keeps its PTYs when the workspace moves (N5).
      if (!isPtyInClaimedGroup(state, read, change.workspace, ptyId)) {
        ptyMoves.push({ ptyId, from: change.fromWindowKey, to: change.toWindowKey })
      }
    }
  }
  const workspaceMoved = new Set(ptyMoves.map((move) => move.ptyId))
  const holderSync = new Set([...groupChanged, ...(params.forceHolderSync ?? [])])
  for (const move of ptyHolderMoves(state, read, holderSync)) {
    if (!workspaceMoved.has(move.ptyId)) {
      ptyMoves.push(move)
    }
  }
  const movedPtys: { ptyId: string; fromWindowKey: string }[] = []
  for (const { ptyId, from, to } of ptyMoves) {
    const heldInput = params.heldInputByPty.get(ptyId)
    if (!ports.ptys.movePtyToWindow(ptyId, to, heldInput)) {
      for (let index = movedPtys.length - 1; index >= 0; index -= 1) {
        const reverted = movedPtys[index]
        ports.ptys.movePtyToWindow(reverted.ptyId, reverted.fromWindowKey)
      }
      state.claimsByWindow = prevClaimsByWindow
      state.claimByItem = prevClaimByItem
      state.applied = prevApplied
      state.appliedGroups = prevAppliedGroups
      for (const [key, holder] of prevHolders) {
        state.holderByPty.set(key, holder)
      }
      state.viewsByWindow = prevViews
      state.windowNumberByKey = prevWindowNumbers
      state.parentWindowKeyByWindow = prevParentWindows
      state.syncHasClaims()
      deliverHeldInputToCurrentOwners(state, ports, params.heldInputByPty, deliveredHeldPtys)
      const failureTarget = params.requiredLiveTargetWindowKey ?? to
      const affectedWorkspaces = [...applicableChanges.map((c) => c.workspace), ...groupChanged]
      const sources = new Set([...applicableBatches.map((batch) => batch.fromWindowKey), from])
      for (const source of sources) {
        if (ports.windows.isLive(source)) {
          ports.windows.sendMoveFailed(source, {
            workspaces: affectedWorkspaces,
            targetWindowKey: failureTarget,
            reason: 'pty_holder_move_failed'
          })
        }
      }
      return { ok: false, code: 'commit_failed' }
    }
    if (heldInput) {
      deliveredHeldPtys.add(ptyId)
    }
    state.holderByPty.set(ptyId, to)
    movedPtys.push({ ptyId, fromWindowKey: from })
  }
  // Deliver any remaining heldInput for PTYs whose ownership settled on their current owner.
  deliverHeldInputToCurrentOwners(state, ports, params.heldInputByPty, deliveredHeldPtys)

  // Persist updated payloads only after PTY moves succeeded.
  if (!state.frozenForQuit) {
    for (const windowKey of mutation.affectedWindowKeys) {
      if (state.claimsByWindow.has(windowKey)) {
        state.persistWindowPayload(ports, windowKey, plan.roots)
      } else {
        ports.persistence.clearWindowPayload(windowKey)
      }
    }
  }

  // 4. Publish layout frames through the stream; a commit inside a layout write rides that write's frame.
  const published = new Set(applicableChanges.map((c) => c.workspace))
  if (!params.insideLayoutWrite) {
    for (const ws of groupChanged) {
      published.add(ws)
    }
  }
  if (published.size > 0) {
    ports.layout.publishOwnerChange([...published])
  }

  // 5. Close any windows whose primary claim dropped.
  for (const closingKey of windowsToClose) {
    ports.windows.closeWindow(closingKey)
  }

  // 6. Broadcast updated snapshot and send moved notices.
  ports.windows.broadcastChanged(state.claimsSnapshot())
  sendOwnershipMovedNotices({
    ports,
    batches: applicableBatches,
    reason: params.reason,
    closedItem: params.closedItem,
    closingFromWindowKey: params.closingFromWindowKey
  })

  return { ok: true, appliedChanges: applicableChanges }
}
