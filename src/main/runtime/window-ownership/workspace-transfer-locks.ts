// Per-workspace transfer locks: a transfer holds its workspaces from quiesce to commit.

import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'

export class WorkspaceTransferLocks {
  private readonly counts = new Map<WorkspaceIdentity, number>()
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
      const waiting = this.waiters.get(ws)
      this.waiters.delete(ws)
      waiting?.forEach((resolve) => resolve())
    }
    this.onChanged([...this.counts.keys()])
  }
}
