import type { OrchestrationDb } from '../db/orchestration-db'

/** Tells federation work in flight that a relay reset or a server removal has superseded it. */
export class FederationWorkFence {
  private resets = 0
  private removals = 0
  private readonly removedAt = new Map<string, number>()

  constructor(private readonly currentDb: () => OrchestrationDb) {}

  reset(): void {
    this.resets += 1
    this.removedAt.clear()
  }

  removeServer(environmentId: string): void {
    this.removals += 1
    this.removedAt.set(environmentId, this.removals)
  }

  /** True until any server is removed, for work that knows its server only by selector. */
  forAnyServer(): () => boolean {
    const { resets, removals } = this
    return () => resets === this.resets && removals === this.removals
  }

  /** True until this Dispatch's own server is removed or the database changes. */
  forDispatch(db: OrchestrationDb, dispatchId: string): () => boolean {
    const { resets, removals } = this
    return () =>
      resets === this.resets &&
      this.currentDb() === db &&
      (removals === this.removals || !this.dispatchServerRemovedSince(db, dispatchId, removals))
  }

  private dispatchServerRemovedSince(
    db: OrchestrationDb,
    dispatchId: string,
    removals: number
  ): boolean {
    const environmentId = db.federatedDispatches.getFederatedDispatch(dispatchId)?.environment_id
    return environmentId !== undefined && (this.removedAt.get(environmentId) ?? 0) > removals
  }
}
