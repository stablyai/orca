import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerChange } from '../../../shared/window-ownership/window-owner-resolution'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'

function hostIdOfWorkspaceIdentity(workspace: WorkspaceIdentity): string | null {
  const parsed = parseWorktreeHostIdentity(workspace)
  return parsed ? (getExecutionHostIdFromWorktreeHostIdentity(parsed) ?? null) : null
}

function isRuntimeWorkspaceIdentity(workspace: WorkspaceIdentity): boolean {
  const hostId = hostIdOfWorkspaceIdentity(workspace)
  return hostId !== null && parseExecutionHostId(hostId)?.kind === 'runtime'
}

/**
 * Blocks a receiving window from writing runtime-partition session fields for workspaces that
 * just moved into it until that window re-reads the partition via `session:get`.
 */
export class RuntimeRehydrationBarrier {
  private pendingByWindow = new Map<string, Set<WorkspaceIdentity>>()

  snapshot(): Map<string, Set<WorkspaceIdentity>> {
    const copy = new Map<string, Set<WorkspaceIdentity>>()
    for (const [windowKey, workspaces] of this.pendingByWindow) {
      copy.set(windowKey, new Set(workspaces))
    }
    return copy
  }

  restore(saved: Map<string, Set<WorkspaceIdentity>>): void {
    this.pendingByWindow = saved
  }

  noteOwnershipChanges(changes: readonly WorkspaceOwnerChange[]): void {
    for (const change of changes) {
      if (change.fromWindowKey === change.toWindowKey) {
        continue
      }
      const prevSet = this.pendingByWindow.get(change.fromWindowKey)
      if (prevSet) {
        prevSet.delete(change.workspace)
        if (prevSet.size === 0) {
          this.pendingByWindow.delete(change.fromWindowKey)
        }
      }
      if (!isRuntimeWorkspaceIdentity(change.workspace)) {
        continue
      }
      let nextSet = this.pendingByWindow.get(change.toWindowKey)
      if (!nextSet) {
        nextSet = new Set()
        this.pendingByWindow.set(change.toWindowKey, nextSet)
      }
      nextSet.add(change.workspace)
    }
  }

  clearWindow(windowKey: string): void {
    this.pendingByWindow.delete(windowKey)
  }

  markPartitionHydrated(windowKey: string, hostId: string | null | undefined): void {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (parseExecutionHostId(partition)?.kind !== 'runtime') {
      return
    }
    const pending = this.pendingByWindow.get(windowKey)
    if (!pending) {
      return
    }
    for (const workspace of pending) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        pending.delete(workspace)
      }
    }
    if (pending.size === 0) {
      this.pendingByWindow.delete(windowKey)
    }
  }

  isAwaitingRehydration(windowKey: string, workspace: WorkspaceIdentity): boolean {
    return this.pendingByWindow.get(windowKey)?.has(workspace) === true
  }

  hasPendingRehydration(windowKey: string, hostId?: string | null): boolean {
    const pending = this.pendingByWindow.get(windowKey)
    if (!pending || pending.size === 0) {
      return false
    }
    if (hostId === undefined) {
      return true
    }
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (parseExecutionHostId(partition)?.kind !== 'runtime') {
      return false
    }
    for (const workspace of pending) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        return true
      }
    }
    return false
  }
}

export type RuntimeRehydrationReader = Pick<
  RuntimeRehydrationBarrier,
  'isAwaitingRehydration' | 'hasPendingRehydration'
>

const PENDING_REHYDRATION_OWNER_SENTINEL = '__orca_pending_rehydration__'

/**
 * Resolve the effective ownership lookup and secondary-claims flag for a session write,
 * rejecting any runtime-partition workspace that moved into `senderWindowKey` until it re-hydrates.
 */
export function resolveSessionWriteOwnerGate(params: {
  readonly senderWindowKey: string
  readonly hostId: string | null | undefined
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly hasSecondaryClaims: boolean | undefined
  readonly runtimeRehydration?: RuntimeRehydrationReader
}): {
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly hasSecondaryOrBarrier: boolean | undefined
} {
  const awaiting =
    params.runtimeRehydration?.hasPendingRehydration(params.senderWindowKey, params.hostId) === true
  if (!awaiting) {
    return { ownerOf: params.ownerOf, hasSecondaryOrBarrier: params.hasSecondaryClaims }
  }
  return {
    ownerOf: (ws) =>
      params.runtimeRehydration?.isAwaitingRehydration(params.senderWindowKey, ws)
        ? PENDING_REHYDRATION_OWNER_SENTINEL
        : params.ownerOf(ws),
    hasSecondaryOrBarrier: true
  }
}
