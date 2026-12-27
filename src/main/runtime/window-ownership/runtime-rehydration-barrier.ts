import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerChange } from '../../../shared/window-ownership/window-owner-resolution'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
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

function isWritablePartitionHost(hostId: string | null | undefined): boolean {
  if (!hostId || isTeammateViewHostId(hostId) || isTeammateHomesSessionPartition(hostId)) {
    return false
  }
  return parseExecutionHostId(hostId) !== null
}

function isWritableWorkspaceIdentity(workspace: WorkspaceIdentity): boolean {
  return isWritablePartitionHost(hostIdOfWorkspaceIdentity(workspace))
}

export type RuntimeRehydrationBarrierOptions = {
  readonly ttlMs?: number
  readonly now?: () => number
  readonly onReleaseLog?: (message: string) => void
}

export type RuntimeRehydrationBarrierSnapshot = {
  readonly pendingByWindow: Map<string, Map<WorkspaceIdentity, number>>
  readonly unhydratedByWindow: Map<string, Set<WorkspaceIdentity>>
}

/**
 * Blocks a receiving window from writing session fields for workspaces that just moved into it
 * until that window re-reads them via `session:get` (or until the write hold is released/expires).
 * Also remembers moved-in workspaces never hydrated via `session:get` so omitting them from a save
 * cannot drop stored scrollback, drafts, browser pages, or selections even after the hold lifts.
 */
export class RuntimeRehydrationBarrier {
  private pendingByWindow = new Map<string, Map<WorkspaceIdentity, number>>()
  private unhydratedByWindow = new Map<string, Set<WorkspaceIdentity>>()
  /** By partition: stored workspaces no window is shown, so no save of theirs may drop one. */
  private readonly hiddenByPartition = new Map<string, ReadonlySet<WorkspaceIdentity>>()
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

  snapshot(): RuntimeRehydrationBarrierSnapshot {
    const pendingByWindow = new Map<string, Map<WorkspaceIdentity, number>>()
    for (const [windowKey, workspaces] of this.pendingByWindow) {
      pendingByWindow.set(windowKey, new Map(workspaces))
    }
    const unhydratedByWindow = new Map<string, Set<WorkspaceIdentity>>()
    for (const [windowKey, workspaces] of this.unhydratedByWindow) {
      unhydratedByWindow.set(windowKey, new Set(workspaces))
    }
    return { pendingByWindow, unhydratedByWindow }
  }

  restore(saved: RuntimeRehydrationBarrierSnapshot): void {
    this.pendingByWindow = saved.pendingByWindow
    this.unhydratedByWindow = saved.unhydratedByWindow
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
      const prevUnhydrated = this.unhydratedByWindow.get(change.fromWindowKey)
      if (prevUnhydrated) {
        prevUnhydrated.delete(change.workspace)
        if (prevUnhydrated.size === 0) {
          this.unhydratedByWindow.delete(change.fromWindowKey)
        }
      }
      if (!isWritableWorkspaceIdentity(change.workspace)) {
        continue
      }
      let nextMap = this.pendingByWindow.get(change.toWindowKey)
      if (!nextMap) {
        nextMap = new Map()
        this.pendingByWindow.set(change.toWindowKey, nextMap)
      }
      nextMap.set(change.workspace, expiresAt)
      let nextUnhydrated = this.unhydratedByWindow.get(change.toWindowKey)
      if (!nextUnhydrated) {
        nextUnhydrated = new Set()
        this.unhydratedByWindow.set(change.toWindowKey, nextUnhydrated)
      }
      nextUnhydrated.add(change.workspace)
    }
  }

  clearWindow(windowKey: string, reason?: string): boolean {
    const existing = this.pendingByWindow.get(windowKey)
    const hadUnhydrated = this.unhydratedByWindow.delete(windowKey)
    if (!existing || existing.size === 0) {
      this.pendingByWindow.delete(windowKey)
      return hadUnhydrated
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

  setHiddenWorkspaces(hostId: string | null | undefined, workspaceIds: ReadonlySet<string>): void {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    this.hiddenByPartition.set(
      partition,
      new Set([...workspaceIds].map((id) => workspaceIdentityOf(partition, id)))
    )
  }

  private isHidden(workspace: WorkspaceIdentity): boolean {
    for (const hidden of this.hiddenByPartition.values()) {
      if (hidden.has(workspace)) {
        return true
      }
    }
    return false
  }

  markPartitionHydrated(windowKey: string, hostId: string | null | undefined): void {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritablePartitionHost(partition)) {
      return
    }
    const pending = this.pendingByWindow.get(windowKey)
    if (pending) {
      for (const workspace of pending.keys()) {
        if (hostIdOfWorkspaceIdentity(workspace) === partition) {
          pending.delete(workspace)
        }
      }
      if (pending.size === 0) {
        this.pendingByWindow.delete(windowKey)
      }
    }
    const unhydrated = this.unhydratedByWindow.get(windowKey)
    if (unhydrated) {
      for (const workspace of unhydrated) {
        if (hostIdOfWorkspaceIdentity(workspace) === partition) {
          unhydrated.delete(workspace)
        }
      }
      if (unhydrated.size === 0) {
        this.unhydratedByWindow.delete(windowKey)
      }
    }
  }

  markWorkspacesHydrated(
    windowKey: string,
    hostId: string | null | undefined,
    workspaceKeys: readonly string[]
  ): void {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritablePartitionHost(partition) || workspaceKeys.length === 0) {
      return
    }
    const pending = this.pendingByWindow.get(windowKey)
    const unhydrated = this.unhydratedByWindow.get(windowKey)
    if (!pending && !unhydrated) {
      return
    }
    for (const rawKey of workspaceKeys) {
      const identity = workspaceIdentityOf(
        partition,
        normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
      )
      pending?.delete(identity)
      unhydrated?.delete(identity)
    }
    if (pending && pending.size === 0) {
      this.pendingByWindow.delete(windowKey)
    }
    if (unhydrated && unhydrated.size === 0) {
      this.unhydratedByWindow.delete(windowKey)
    }
  }

  releasePartition(windowKey: string, hostId: string | null | undefined, reason: string): boolean {
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritablePartitionHost(partition)) {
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
    if (!isWritablePartitionHost(partition)) {
      return false
    }
    for (const workspace of pending.keys()) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        return true
      }
    }
    return false
  }

  isWorkspaceUnhydrated(windowKey: string, workspace: WorkspaceIdentity): boolean {
    return (
      this.unhydratedByWindow.get(windowKey)?.has(workspace) === true || this.isHidden(workspace)
    )
  }

  hasUnhydratedWorkspaces(windowKey: string, hostId?: string | null): boolean {
    const hidden = this.hiddenByPartition.get(
      normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    )
    if (hidden?.size) {
      return true
    }
    const unhydrated = this.unhydratedByWindow.get(windowKey)
    if (!unhydrated || unhydrated.size === 0) {
      return false
    }
    if (hostId === undefined) {
      return true
    }
    const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    if (!isWritablePartitionHost(partition)) {
      return false
    }
    for (const workspace of unhydrated) {
      if (hostIdOfWorkspaceIdentity(workspace) === partition) {
        return true
      }
    }
    return false
  }
}

export {
  resolveSessionWriteOwnerGate,
  type RuntimeRehydrationReader
} from './runtime-rehydration-write-gate'
