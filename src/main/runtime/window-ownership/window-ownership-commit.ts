import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  ProjectRootLookup,
  WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export async function quiesceAffectedSources(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly diff: WorkspaceOwnerDiff
  readonly transferId: string
  readonly quiesceTimeoutMs: number
  readonly skipWindows?: ReadonlySet<string>
}): Promise<{
  readonly heldInputByPty: Map<string, string>
  readonly quiescedSources: string[]
}> {
  const { state, ports, diff, transferId, quiesceTimeoutMs, skipWindows } = params
  const workspacesBySource = new Map<string, WorkspaceIdentity[]>()
  for (const change of diff.changes) {
    if (skipWindows?.has(change.fromWindowKey) || !ports.windows.isLive(change.fromWindowKey)) {
      continue
    }
    const list = workspacesBySource.get(change.fromWindowKey)
    if (list) {
      list.push(change.workspace)
    } else {
      workspacesBySource.set(change.fromWindowKey, [change.workspace])
    }
  }
  const heldInputByPty = new Map<string, string>()
  const quiescedSources: string[] = []
  if (workspacesBySource.size === 0) {
    return { heldInputByPty, quiescedSources }
  }
  await Promise.all(
    [...workspacesBySource.entries()].map(async ([sourceWindowKey, workspaces]) => {
      quiescedSources.push(sourceWindowKey)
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
        for (const [ptyId, text] of Object.entries(response.heldInput)) {
          if (text.length > 0) {
            heldInputByPty.set(ptyId, (heldInputByPty.get(ptyId) ?? '') + text)
          }
        }
      } catch {
        // A crashed/disposing source window skips quiesce cleanly.
      }
    })
  )
  return { heldInputByPty, quiescedSources }
}

/** Step 3 (§4.3): one synchronous task with no await so no observer can see a half-moved workspace. */
export function commitOwnershipTransferSync(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly nextWindows: readonly WindowClaims[]
  readonly windowsToClose: readonly string[]
  readonly affectedWindowKeys: readonly string[]
  readonly diff: WorkspaceOwnerDiff
  readonly roots: ProjectRootLookup
  readonly heldInputByPty: ReadonlyMap<string, string>
  readonly reason: TransferReason
  readonly requiredLiveTargetWindowKey?: string
  readonly targetViewUpdate?: { readonly windowKey: string; readonly view: WindowOwnershipView }
}):
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'target_failed' | 'commit_failed' } {
  const { state, ports } = params
  if (
    params.requiredLiveTargetWindowKey &&
    params.requiredLiveTargetWindowKey !== MAIN_WINDOW_KEY &&
    !ports.windows.isLive(params.requiredLiveTargetWindowKey)
  ) {
    return { ok: false, code: 'target_failed' }
  }
  for (const batch of params.diff.batches) {
    if (batch.toWindowKey !== MAIN_WINDOW_KEY && !ports.windows.isLive(batch.toWindowKey)) {
      return { ok: false, code: 'target_failed' }
    }
  }

  // Snapshot previous state for synchronous rollback if any PTY holder move fails.
  const prevClaimsByWindow = new Map<string, WindowClaim[]>()
  for (const [key, list] of state.claimsByWindow) {
    prevClaimsByWindow.set(key, list.map(cloneWindowClaim))
  }
  const prevClaimByItem = new Map(state.claimByItem)
  const prevApplied = new Map(state.applied)
  const prevViews = new Map(state.viewsByWindow)

  // 1. Update claims, index, applied owners, and views.
  state.replaceClaimsTable(params.nextWindows)
  for (const change of params.diff.changes) {
    if (change.toWindowKey === MAIN_WINDOW_KEY) {
      state.applied.delete(change.workspace)
    } else {
      state.applied.set(change.workspace, change.toWindowKey)
    }
  }
  if (params.targetViewUpdate) {
    state.viewsByWindow.set(params.targetViewUpdate.windowKey, params.targetViewUpdate.view)
  }
  for (const closingKey of params.windowsToClose) {
    state.viewsByWindow.delete(closingKey)
  }

  // 2 & 3. Move PTY holders (attach-before-detach) and pass heldInput.
  const movedPtys: { ptyId: string; fromWindowKey: string }[] = []
  for (const change of params.diff.changes) {
    const ptyIds = state.ptysByWorkspace.get(change.workspace)
    if (!ptyIds) {
      continue
    }
    for (const ptyId of ptyIds) {
      const heldInput = params.heldInputByPty.get(ptyId)
      const moved = ports.ptys.movePtyToWindow(ptyId, change.toWindowKey, heldInput)
      if (!moved) {
        for (let index = movedPtys.length - 1; index >= 0; index -= 1) {
          const reverted = movedPtys[index]
          ports.ptys.movePtyToWindow(reverted.ptyId, reverted.fromWindowKey)
        }
        state.claimsByWindow = prevClaimsByWindow
        state.claimByItem = prevClaimByItem
        state.applied = prevApplied
        state.viewsByWindow = prevViews
        state.syncHasClaims()
        const failureTarget = params.requiredLiveTargetWindowKey ?? change.toWindowKey
        const affectedWorkspaces = params.diff.changes.map((c) => c.workspace)
        for (const batch of params.diff.batches) {
          if (ports.windows.isLive(batch.fromWindowKey)) {
            ports.windows.sendMoveFailed(batch.fromWindowKey, {
              workspaces: affectedWorkspaces,
              targetWindowKey: failureTarget,
              reason: 'pty_holder_move_failed'
            })
          }
        }
        return { ok: false, code: 'commit_failed' }
      }
      movedPtys.push({ ptyId, fromWindowKey: change.fromWindowKey })
    }
  }

  // Persist updated payloads only after PTY moves succeeded.
  if (!state.frozenForQuit) {
    for (const windowKey of params.affectedWindowKeys) {
      if (state.claimsByWindow.has(windowKey)) {
        state.persistWindowPayload(ports, windowKey, params.roots)
      } else {
        ports.persistence.clearWindowPayload(windowKey)
      }
    }
  }

  // 4. Publish layout frames through the stream.
  if (params.diff.changes.length > 0) {
    ports.layout.publishOwnerChange(params.diff.changes.map((c) => c.workspace))
  }

  // 5. Close any windows whose primary claim dropped.
  for (const closingKey of params.windowsToClose) {
    ports.windows.closeWindow(closingKey)
  }

  // 6. Broadcast updated snapshot and send moved notices.
  ports.windows.broadcastChanged(state.claimsSnapshot())
  for (const batch of params.diff.batches) {
    const notice = {
      workspaces: batch.workspaces,
      fromWindowKey: batch.fromWindowKey,
      toWindowKey: batch.toWindowKey,
      reason: params.reason
    }
    if (ports.windows.isLive(batch.fromWindowKey)) {
      ports.windows.sendMoved(batch.fromWindowKey, notice)
    }
    if (
      params.reason === 'window-closed' &&
      batch.toWindowKey !== batch.fromWindowKey &&
      ports.windows.isLive(batch.toWindowKey)
    ) {
      ports.windows.sendMoved(batch.toWindowKey, notice)
    }
  }

  return { ok: true }
}
