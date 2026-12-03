// Per-window RendererStatusReplica pool with O(1) merged pane lookup so every full window's
// status batches reach phones without scanning N windows or resetting another window's replica.

import type { OrcaRuntimeWithRuntimeId } from '../construction/runtime-identity-state'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import type {
  RendererStatusAck,
  RendererStatusPublication
} from '../../../shared/agent-status/renderer-status-publication'
import { RendererStatusReplica, type RendererStatusMember } from './renderer-status-replica'

type ActivePaneOwner = { windowId: number; order: number }

export class WindowStatusReplicaPool {
  private readonly byWindow = new Map<number, RendererStatusReplica>()
  private readonly activePanesByWindow = new Map<number, Set<string>>()
  private readonly memberPanesByWindow = new Map<number, Map<string, string>>()
  /** Pane key → newest window holding an active status row for that pane (O(1) lookup). */
  private readonly primaryActiveByPane = new Map<string, ActivePaneOwner>()
  /** Only populated when >1 live window holds an active status row for the same pane. */
  private readonly overflowActiveByPane = new Map<string, Map<number, number>>()
  /** Pane key → a window whose replica tracks membership for that pane (fallback when no active row). */
  private readonly primaryMemberByPane = new Map<string, number>()
  private readonly overflowMemberByPane = new Map<string, Set<number>>()
  private order = 0

  ensureReplica(windowId: number): RendererStatusReplica {
    let replica = this.byWindow.get(windowId)
    if (!replica) {
      replica = new RendererStatusReplica()
      this.byWindow.set(windowId, replica)
    }
    return replica
  }

  hasWorktree(windowId: number, worktreeId: string): boolean {
    const memberWorktrees = this.memberPanesByWindow.get(windowId)
    if (!memberWorktrees) {
      return false
    }
    for (const candidate of memberWorktrees.values()) {
      if (candidate === worktreeId) {
        return true
      }
    }
    return false
  }

  clear(): void {
    this.byWindow.clear()
    this.activePanesByWindow.clear()
    this.memberPanesByWindow.clear()
    this.primaryActiveByPane.clear()
    this.overflowActiveByPane.clear()
    this.primaryMemberByPane.clear()
    this.overflowMemberByPane.clear()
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
      this.clearWindowActivePanes(windowId)
      for (const paneKey of replica.activePaneKeys()) {
        this.markPaneActive(windowId, paneKey)
      }
    } else {
      for (const record of batch.rows) {
        if (replica.hasActiveRow(record.paneKey)) {
          this.markPaneActive(windowId, record.paneKey)
        } else {
          this.clearPaneActive(windowId, record.paneKey)
        }
      }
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
    replica.beginEpoch(epoch)
    if (epochChanged) {
      this.clearWindowActivePanes(windowId)
    }
    const previousPanes: string[] = []
    for (const worktreeId of worktrees) {
      for (const paneKey of replica.memberPaneKeysForWorktree(worktreeId)) {
        previousPanes.push(paneKey)
      }
    }
    const changed = replica.reconcileGraph(incoming, worktrees)
    for (const paneKey of previousPanes) {
      if (!incoming.has(paneKey)) {
        this.clearPaneActive(windowId, paneKey)
        this.clearPaneMember(windowId, paneKey)
      }
    }
    for (const [paneKey, member] of incoming) {
      this.markPaneMember(windowId, paneKey, member.worktreeId)
      if (replica.hasActiveRow(paneKey)) {
        this.markPaneActive(windowId, paneKey)
      } else {
        this.clearPaneActive(windowId, paneKey)
      }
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
    const activePanes = this.activePanesByWindow.get(windowId)
    const memberWorktrees = this.memberPanesByWindow.get(windowId)
    if (activePanes) {
      for (const paneKey of activePanes) {
        const worktreeId = memberWorktrees?.get(paneKey)
        if (worktreeId) {
          affectedWorktrees.add(worktreeId)
        }
      }
    }
    this.clearWindowActivePanes(windowId)
    if (memberWorktrees) {
      for (const paneKey of Array.from(memberWorktrees.keys())) {
        this.clearPaneMember(windowId, paneKey)
      }
      this.memberPanesByWindow.delete(windowId)
    }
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

  /** O(1) merged lookup across all live windows: active status wins, else any window tracking the pane. */
  get(paneKey: string): { row: AgentStatusEntry | undefined } | undefined {
    const activeOwner = this.primaryActiveByPane.get(paneKey)
    if (activeOwner) {
      const value = this.byWindow.get(activeOwner.windowId)?.get(paneKey)
      if (value) {
        return value
      }
    }
    const memberOwner = this.primaryMemberByPane.get(paneKey)
    if (memberOwner !== undefined) {
      return this.byWindow.get(memberOwner)?.get(paneKey)
    }
    return undefined
  }

  private markPaneActive(windowId: number, paneKey: string): void {
    let windowPanes = this.activePanesByWindow.get(windowId)
    if (!windowPanes) {
      windowPanes = new Set()
      this.activePanesByWindow.set(windowId, windowPanes)
    }
    windowPanes.add(paneKey)
    const order = ++this.order
    const current = this.primaryActiveByPane.get(paneKey)
    if (!current || current.windowId === windowId) {
      this.primaryActiveByPane.set(paneKey, { windowId, order })
      return
    }
    let overflow = this.overflowActiveByPane.get(paneKey)
    if (!overflow) {
      overflow = new Map()
      this.overflowActiveByPane.set(paneKey, overflow)
    }
    overflow.delete(windowId)
    overflow.set(current.windowId, current.order)
    this.primaryActiveByPane.set(paneKey, { windowId, order })
  }

  private clearPaneActive(windowId: number, paneKey: string): void {
    this.activePanesByWindow.get(windowId)?.delete(paneKey)
    const current = this.primaryActiveByPane.get(paneKey)
    if (!current) {
      return
    }
    const overflow = this.overflowActiveByPane.get(paneKey)
    if (current.windowId !== windowId) {
      overflow?.delete(windowId)
      if (overflow && overflow.size === 0) {
        this.overflowActiveByPane.delete(paneKey)
      }
      return
    }
    let best: ActivePaneOwner | undefined
    for (const [candidateWindowId, candidateOrder] of overflow ?? []) {
      if (!best || candidateOrder > best.order) {
        best = { windowId: candidateWindowId, order: candidateOrder }
      }
    }
    if (!best) {
      this.primaryActiveByPane.delete(paneKey)
      this.overflowActiveByPane.delete(paneKey)
      return
    }
    overflow?.delete(best.windowId)
    if (overflow && overflow.size === 0) {
      this.overflowActiveByPane.delete(paneKey)
    }
    this.primaryActiveByPane.set(paneKey, best)
  }

  private clearWindowActivePanes(windowId: number): void {
    const panes = this.activePanesByWindow.get(windowId)
    if (!panes) {
      return
    }
    for (const paneKey of Array.from(panes)) {
      this.clearPaneActive(windowId, paneKey)
    }
    this.activePanesByWindow.delete(windowId)
  }

  private markPaneMember(windowId: number, paneKey: string, worktreeId: string): void {
    let members = this.memberPanesByWindow.get(windowId)
    if (!members) {
      members = new Map()
      this.memberPanesByWindow.set(windowId, members)
    }
    members.set(paneKey, worktreeId)
    const current = this.primaryMemberByPane.get(paneKey)
    if (current === undefined || current === windowId) {
      this.primaryMemberByPane.set(paneKey, windowId)
      return
    }
    let overflow = this.overflowMemberByPane.get(paneKey)
    if (!overflow) {
      overflow = new Set()
      this.overflowMemberByPane.set(paneKey, overflow)
    }
    overflow.add(windowId)
  }

  private clearPaneMember(windowId: number, paneKey: string): void {
    this.memberPanesByWindow.get(windowId)?.delete(paneKey)
    const current = this.primaryMemberByPane.get(paneKey)
    const overflow = this.overflowMemberByPane.get(paneKey)
    if (current !== windowId) {
      overflow?.delete(windowId)
      if (overflow && overflow.size === 0) {
        this.overflowMemberByPane.delete(paneKey)
      }
      return
    }
    const next = overflow?.values().next().value
    if (next === undefined) {
      this.primaryMemberByPane.delete(paneKey)
      this.overflowMemberByPane.delete(paneKey)
      return
    }
    overflow!.delete(next)
    if (overflow!.size === 0) {
      this.overflowMemberByPane.delete(paneKey)
    }
    this.primaryMemberByPane.set(paneKey, next)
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
