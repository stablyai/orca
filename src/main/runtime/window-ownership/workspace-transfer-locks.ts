// Per-workspace transfer locks: a transfer holds its workspaces from quiesce to commit.

import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'

export class WorkspaceTransferLocks {
  private readonly counts = new Map<WorkspaceIdentity, number>()
  /** Locked workspaces whose move windows already show; only its save is still running. */
  private readonly saving = new Set<WorkspaceIdentity>()
  private readonly waiters = new Map<WorkspaceIdentity, (() => void)[]>()

  constructor(
    private readonly onChanged: (locked: readonly WorkspaceIdentity[]) => void = () => {}
  ) {}

  isLocked(ws: WorkspaceIdentity): boolean {
    return (this.counts.get(ws) ?? 0) > 0
  }

  lock(workspaces: Iterable<WorkspaceIdentity>): void {
    for (const ws of workspaces) {
      this.counts.set(ws, (this.counts.get(ws) ?? 0) + 1)
    }
    this.onChanged([...this.counts.keys()])
  }

  markSaving(ws: WorkspaceIdentity): void {
    if (this.isLocked(ws)) {
      this.saving.add(ws)
    }
  }

  isSaving(ws: WorkspaceIdentity): boolean {
    return this.saving.has(ws)
  }

  /** Windows show a committed move before its save ends, so the next move waits instead of being refused. */
  async whenSaved(workspaces: readonly WorkspaceIdentity[]): Promise<void> {
    await Promise.all(
      workspaces.filter((ws) => this.isSaving(ws)).map((ws) => this.whenUnlocked(ws))
    )
  }

  whenUnlocked(ws: WorkspaceIdentity): Promise<void> {
    if (!this.isLocked(ws)) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.waiters.set(ws, [...(this.waiters.get(ws) ?? []), resolve])
    })
  }

  unlock(workspaces: Iterable<WorkspaceIdentity>): void {
    for (const ws of workspaces) {
      const next = (this.counts.get(ws) ?? 0) - 1
      if (next > 0) {
        this.counts.set(ws, next)
        continue
      }
      this.counts.delete(ws)
      this.saving.delete(ws)
      const waiting = this.waiters.get(ws)
      this.waiters.delete(ws)
      waiting?.forEach((resolve) => resolve())
    }
    this.onChanged([...this.counts.keys()])
  }
}
