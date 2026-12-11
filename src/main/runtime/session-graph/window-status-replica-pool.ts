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
  /** Pane key → the window that last reported an active status row for it; it wins a merged read. */
  private readonly lastActiveWindowByPane = new Map<string, number>()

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
    this.byWindow.clear()
    this.lastActiveWindowByPane.clear()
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
    if (replica.currentEpoch() !== epoch) {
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

  /** Merged lookup across the open windows: an active status row wins, else any window tracking the pane. */
  get(paneKey: string): { row: AgentStatusEntry | undefined } | undefined {
    const lastActive = this.byWindow.get(this.lastActiveWindowByPane.get(paneKey) ?? -1)
    if (lastActive?.hasActiveRow(paneKey)) {
      const value = lastActive.get(paneKey)
      if (value) {
        return value
      }
    }
    for (const replica of this.byWindow.values()) {
      if (replica.hasActiveRow(paneKey)) {
        const value = replica.get(paneKey)
        if (value) {
          return value
        }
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
    for (const [paneKey, owner] of this.lastActiveWindowByPane) {
      if (owner === windowId) {
        this.lastActiveWindowByPane.delete(paneKey)
      }
    }
  }

  private noteActive(windowId: number, replica: RendererStatusReplica, paneKey: string): void {
    if (replica.hasActiveRow(paneKey)) {
      this.lastActiveWindowByPane.set(paneKey, windowId)
    } else if (this.lastActiveWindowByPane.get(paneKey) === windowId) {
      this.lastActiveWindowByPane.delete(paneKey)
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
