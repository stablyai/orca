// Per-window RendererStatusReplica pool so every full window's status batches reach phones
// without resetting another window's replica.

import type { OrcaRuntimeWithRuntimeId } from '../construction/runtime-identity-state'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import type {
  RendererStatusAck,
  RendererStatusPublication
} from '../../../shared/agent-status/renderer-status-publication'
import { RendererStatusReplica, type RendererStatusMember } from './renderer-status-replica'

export class WindowStatusReplicaPool {
  private readonly byWindow = new Map<number, RendererStatusReplica>()
  /** Pane key → windows holding an active status row for it, oldest report first; the newest wins a merged read. */
  private readonly activeWindowsByPane = new Map<string, number[]>()
  private _version = 0

  /** Monotonic version bumped on any replica membership, active-row, epoch, or window change. */
  get version(): number {
    return this._version
  }

  ensureReplica(windowId: number): RendererStatusReplica {
    let replica = this.byWindow.get(windowId)
    if (!replica) {
      replica = new RendererStatusReplica()
      this.byWindow.set(windowId, replica)
    }
    return replica
  }

  hasWorktree(windowId: number, worktreeId: string): boolean {
    const replica = this.byWindow.get(windowId)
    if (!replica) {
      return false
    }
    for (const _paneKey of replica.memberPaneKeysForWorktree(worktreeId)) {
      return true
    }
    return false
  }

  clear(): void {
    if (this.byWindow.size > 0 || this.activeWindowsByPane.size > 0) {
      this._version += 1
    }
    this.byWindow.clear()
    this.activeWindowsByPane.clear()
  }

  apply(
    windowId: number,
    batch: RendererStatusPublication
  ): RendererStatusAck & { worktrees: Set<string> } {
    const replica = this.ensureReplica(windowId)
    const result = replica.apply(batch)
    if (!result.accepted) {
      return result
    }
    this._version += 1
    if (batch.type === 'snapshot') {
      this.forgetWindow(windowId)
    }
    const paneKeys =
      batch.type === 'snapshot' ? replica.activePaneKeys() : batch.rows.map((row) => row.paneKey)
    for (const paneKey of paneKeys) {
      this.noteActive(windowId, replica, paneKey)
    }
    return result
  }

  reconcileGraph(
    windowId: number,
    epoch: string,
    incoming: Map<string, RendererStatusMember>,
    worktrees: ReadonlySet<string>
  ): Set<string> {
    const replica = this.ensureReplica(windowId)
    const epochChanged = replica.currentEpoch() !== epoch
    if (epochChanged) {
      this.forgetWindow(windowId)
    }
    replica.beginEpoch(epoch)
    const previousPanes: string[] = []
    for (const worktreeId of worktrees) {
      previousPanes.push(...replica.memberPaneKeysForWorktree(worktreeId))
    }
    const changed = replica.reconcileGraph(incoming, worktrees)
    for (const paneKey of previousPanes) {
      this.noteActive(windowId, replica, paneKey)
    }
    for (const paneKey of incoming.keys()) {
      this.noteActive(windowId, replica, paneKey)
    }
    if (epochChanged || changed.size > 0 || previousPanes.length > 0 || incoming.size > 0) {
      this._version += 1
    }
    return changed
  }

  *membersForWorktree(
    windowId: number,
    worktreeId: string
  ): IterableIterator<RendererStatusMember> {
    const replica = this.byWindow.get(windowId)
    if (!replica) {
      return
    }
    yield* replica.membersForWorktree(worktreeId)
  }

  /** Drops a closing or failed window's status replica; returns worktrees whose shown status may have changed. */
  dropWindow(windowId: number): Set<string> {
    const affectedWorktrees = new Set<string>()
    const replica = this.byWindow.get(windowId)
    if (!replica) {
      return affectedWorktrees
    }
    for (const paneKey of replica.activePaneKeys()) {
      const worktreeId = replica.memberWorktreeId(paneKey)
      if (worktreeId) {
        affectedWorktrees.add(worktreeId)
      }
    }
    this.forgetWindow(windowId)
    this.byWindow.delete(windowId)
    this._version += 1
    return affectedWorktrees
  }

  awaitingSnapshot(
    worktreeId: string,
    authoritativeWindowId: number | null,
    generation: string | null
  ): boolean {
    if (authoritativeWindowId === null) {
      return false
    }
    return (
      this.byWindow.get(authoritativeWindowId)?.awaitingSnapshot(worktreeId, generation) ?? false
    )
  }

  unseededWorktrees(windowId?: number): Iterable<string> {
    if (windowId !== undefined) {
      return this.byWindow.get(windowId)?.unseededWorktrees() ?? []
    }
    const worktrees = new Set<string>()
    for (const replica of this.byWindow.values()) {
      for (const worktreeId of replica.unseededWorktrees()) {
        worktrees.add(worktreeId)
      }
    }
    return worktrees
  }

  /** Lightweight check for session-tabs freshness without allocating a status envelope or shaping empty rows. */
  paneState(paneKey: string): 'absent' | 'empty' | 'active' {
    if (this.byWindow.size === 0) {
      return 'absent'
    }
    if (this.activeWindowsByPane.has(paneKey)) {
      return 'active'
    }
    for (const replica of this.byWindow.values()) {
      if (replica.hasMember(paneKey)) {
        return 'empty'
      }
    }
    return 'absent'
  }

  /** Merged lookup across the open windows: an active status row wins, else any window tracking the pane. */
  get(paneKey: string): { row: AgentStatusEntry | undefined } | undefined {
    const activeWindows = this.activeWindowsByPane.get(paneKey) ?? []
    for (let i = activeWindows.length - 1; i >= 0; i--) {
      const value = this.byWindow.get(activeWindows[i]!)?.get(paneKey)
      if (value) {
        return value
      }
    }
    for (const replica of this.byWindow.values()) {
      const value = replica.get(paneKey)
      if (value) {
        return value
      }
    }
    return undefined
  }

  private forgetWindow(windowId: number): void {
    for (const paneKey of this.activeWindowsByPane.keys()) {
      this.removeActiveWindow(paneKey, windowId)
    }
  }

  private removeActiveWindow(paneKey: string, windowId: number): void {
    const windows = this.activeWindowsByPane.get(paneKey)
    const index = windows?.indexOf(windowId) ?? -1
    if (index < 0) {
      return
    }
    windows!.splice(index, 1)
    if (windows!.length === 0) {
      this.activeWindowsByPane.delete(paneKey)
    }
  }

  private noteActive(windowId: number, replica: RendererStatusReplica, paneKey: string): void {
    this.removeActiveWindow(paneKey, windowId)
    if (replica.hasActiveRow(paneKey)) {
      const windows = this.activeWindowsByPane.get(paneKey)
      if (windows) {
        windows.push(windowId)
      } else {
        this.activeWindowsByPane.set(paneKey, [windowId])
      }
    }
  }
}

const pools = new WeakMap<OrcaRuntimeWithRuntimeId, WindowStatusReplicaPool>()

export function windowStatusReplicaPool(
  runtime: OrcaRuntimeWithRuntimeId
): WindowStatusReplicaPool {
  let pool = pools.get(runtime)
  if (!pool) {
    pools.set(runtime, (pool = new WindowStatusReplicaPool()))
  }
  return pool
}
