import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShareLookup } from './window-view-split-fence'
import type { WorkspaceOwnerChange } from '../../../shared/window-ownership/window-owner-resolution'
import { isTeammateViewHostId } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { isTeammateHomesSessionPartition } from '../../../shared/workspace-session/teammate-homes-session-partition'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'

/** Upper bound on a pending move-in barrier so a lost read or reload can never wedge writes or shutdown. */
export const DEFAULT_REHYDRATION_BARRIER_TTL_MS = 5_000

function hostIdOfWorkspaceIdentity(workspace: WorkspaceIdentity): string | null {
  const parsed = parseWorktreeHostIdentity(workspace)
  return parsed ? (getExecutionHostIdFromWorktreeHostIdentity(parsed) ?? null) : null
}

function isWritableRuntimePartitionHost(hostId: string | null | undefined): boolean {
  if (!hostId || isTeammateViewHostId(hostId) || isTeammateHomesSessionPartition(hostId)) {
    return false
  }
  return parseExecutionHostId(hostId)?.kind === 'runtime'
}

function isWritableRuntimeWorkspaceIdentity(workspace: WorkspaceIdentity): boolean {
  return isWritableRuntimePartitionHost(hostIdOfWorkspaceIdentity(workspace))
}

export type RuntimeRehydrationBarrierOptions = {
  readonly ttlMs?: number
  readonly now?: () => number
  readonly onReleaseLog?: (message: string) => void
}

/**
 * Blocks a receiving window from writing runtime-partition session fields for workspaces that
 * just moved into it until that window re-reads the partition via `session:get` (or until the
 * barrier is explicitly released on failure/reload or expires after `ttlMs`).
 */
export class RuntimeRehydrationBarrier {
  private pendingByWindow = new Map<string, Map<WorkspaceIdentity, number>>()
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly onReleaseLog: (message: string) => void

  constructor(options: RuntimeRehydrationBarrierOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_REHYDRATION_BARRIER_TTL_MS
    this.now = options.now ?? (() => Date.now())
    this.onReleaseLog = options.onReleaseLog ?? ((message) => console.warn(message))
  }

  private pruneExpired(windowKey: string): Map<WorkspaceIdentity, number> | undefined {
    const pending = this.pendingByWindow.get(windowKey)
    if (!pending) {
      return undefined
    }
    const current = this.now()
    let expiredCount = 0
    for (const [workspace, expiresAt] of pending) {
      if (current >= expiresAt) {
        pending.delete(workspace)
        expiredCount += 1
      }
    }
    if (expiredCount > 0) {
      this.onReleaseLog(
        `[window-ownership] Runtime rehydration barrier expired for window ${windowKey} (${expiredCount} workspace(s)); falling back to normal ownership.`
      )
    }
    if (pending.size === 0) {
      this.pendingByWindow.delete(windowKey)
      return undefined
    }
    return pending
  }

  snapshot(): Map<string, Map<WorkspaceIdentity, number>> {
    const copy = new Map<string, Map<WorkspaceIdentity, number>>()
    for (const [windowKey, workspaces] of this.pendingByWindow) {
      copy.set(windowKey, new Map(workspaces))
    }
    return copy
  }

  restore(saved: Map<string, Map<WorkspaceIdentity, number>>): void {
    this.pendingByWindow = saved
  }

  noteOwnershipChanges(changes: readonly WorkspaceOwnerChange[]): void {
    const expiresAt = this.now() + this.ttlMs
    for (const change of changes) {
      if (change.fromWindowKey === change.toWindowKey) {
        continue
      }
      const prevMap = this.pendingByWindow.get(change.fromWindowKey)
      if (prevMap) {
        prevMap.delete(change.workspace)
        if (prevMap.size === 0) {
          this.pendingByWindow.delete(change.fromWindowKey)
        }
      }
      if (!isWritableRuntimeWorkspaceIdentity(change.workspace)) {
        continue
      }
      let nextMap = this.pendingByWindow.get(change.toWindowKey)
      if (!nextMap) {
        nextMap = new Map()
        this.pendingByWindow.set(change.toWindowKey, nextMap)
      }
      nextMap.set(change.workspace, expiresAt)
    }
  }

  clearWindow(windowKey: string, reason?: string): boolean {
    const existing = this.pendingByWindow.get(windowKey)
    if (!existing || existing.size === 0) {
      this.pendingByWindow.delete(windowKey)
      return false
    }
    const count = existing.size
    this.pendingByWindow.delete(windowKey)
    if (reason) {
      this.onReleaseLog(
        `[window-ownership] Released runtime rehydration barrier for window ${windowKey} (${count} workspace(s), reason=${reason}).`
      )
    }
    return true
  }

  markPartitionHydrated(windowKey: string, hostId: string | null | undefined): void {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritableRuntimePartitionHost(partition)) {
      return
    }
    const pending = this.pendingByWindow.get(windowKey)
    if (!pending) {
      return
    }
    for (const workspace of pending.keys()) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        pending.delete(workspace)
      }
    }
    if (pending.size === 0) {
      this.pendingByWindow.delete(windowKey)
    }
  }

  releasePartition(windowKey: string, hostId: string | null | undefined, reason: string): boolean {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritableRuntimePartitionHost(partition)) {
      return false
    }
    const pending = this.pendingByWindow.get(windowKey)
    if (!pending) {
      return false
    }
    let cleared = 0
    for (const workspace of pending.keys()) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        pending.delete(workspace)
        cleared += 1
      }
    }
    if (pending.size === 0) {
      this.pendingByWindow.delete(windowKey)
    }
    if (cleared > 0) {
      this.onReleaseLog(
        `[window-ownership] Released runtime rehydration barrier for window ${windowKey} partition ${partition} (${cleared} workspace(s), reason=${reason}).`
      )
      return true
    }
    return false
  }

  isAwaitingRehydration(windowKey: string, workspace: WorkspaceIdentity): boolean {
    return this.pruneExpired(windowKey)?.has(workspace) === true
  }

  hasPendingRehydration(windowKey: string, hostId?: string | null): boolean {
    const pending = this.pruneExpired(windowKey)
    if (!pending || pending.size === 0) {
      return false
    }
    if (hostId === undefined) {
      return true
    }
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritableRuntimePartitionHost(partition)) {
      return false
    }
    for (const workspace of pending.keys()) {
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
  readonly shareOf?: WorkspaceShareLookup
  readonly hasSecondaryClaims: boolean | undefined
  readonly runtimeRehydration?: RuntimeRehydrationReader
}): {
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly shareOf?: WorkspaceShareLookup
  readonly hasSecondaryOrBarrier: boolean | undefined
} {
  const awaiting =
    params.runtimeRehydration?.hasPendingRehydration(params.senderWindowKey, params.hostId) === true
  if (!awaiting) {
    return {
      ownerOf: params.ownerOf,
      ...(params.shareOf ? { shareOf: params.shareOf } : {}),
      hasSecondaryOrBarrier: params.hasSecondaryClaims
    }
  }
  return {
    ownerOf: (ws) =>
      params.runtimeRehydration?.isAwaitingRehydration(params.senderWindowKey, ws)
        ? PENDING_REHYDRATION_OWNER_SENTINEL
        : params.ownerOf(ws),
    ...(params.shareOf
      ? {
          shareOf: (windowKey, ws) =>
            params.runtimeRehydration?.isAwaitingRehydration(windowKey, ws)
              ? { kind: 'none' }
              : params.shareOf!(windowKey, ws)
        }
      : {}),
    hasSecondaryOrBarrier: true
  }
}
