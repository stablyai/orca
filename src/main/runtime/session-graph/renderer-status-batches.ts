import type {
  RendererStatusAck,
  RendererStatusPublication
} from '#shared/agent-status/renderer-status-publication'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { WindowGraphAuthority } from './window-graph-authority'
import type { WindowStatusReplicaPool } from './window-status-replica-pool'

export type RendererStatusBatchesHost = {
  readonly authority: WindowGraphAuthority
  readonly snapshots: MobileSessionSnapshotsByWorktree
  statusReplicas(): WindowStatusReplicaPool
  hasTerminalStatusListeners(): boolean
  scheduleTabsChanged(worktreeId: string): void
}

/** Takes the agent statuses a window reports between graphs, and tells the tab lists that show them. */
export class RendererStatusBatches {
  constructor(private readonly host: RendererStatusBatchesHost) {}

  apply(windowId: number, batch: RendererStatusPublication): RendererStatusAck {
    const { authority, snapshots } = this.host
    if (windowId !== authority.windowId) {
      const publisher = authority.publishers.get(windowId)
      if (!publisher || publisher.rendererGeneration !== batch.epoch) {
        return { accepted: false, reason: 'superseded' }
      }
      if (publisher.status !== 'ready' || authority.status !== 'ready') {
        return { accepted: false, reason: 'not-ready' }
      }
    } else if (authority.rendererGeneration !== batch.epoch) {
      return { accepted: false, reason: 'superseded' }
    } else if (authority.status !== 'ready') {
      return { accepted: false, reason: 'not-ready' }
    }
    const { worktrees, ...ack } = this.host.statusReplicas().apply(windowId, batch)
    // Terminal status: with only chat-scoped listeners, owe the bump and build no frame.
    const listened = this.host.hasTerminalStatusListeners()
    for (const worktreeId of worktrees) {
      const snapshot = snapshots.get(worktreeId)
      if (!snapshot) {
        continue
      }
      if (!listened) {
        snapshots.oweUnpublishedVersion(worktreeId)
        continue
      }
      // Status changes invalidate only this phone frame; graph hydration and activity stay idle.
      snapshots.set(worktreeId, { ...snapshot, snapshotVersion: snapshot.snapshotVersion + 1 })
      this.host.scheduleTabsChanged(worktreeId)
    }
    return ack
  }
}
