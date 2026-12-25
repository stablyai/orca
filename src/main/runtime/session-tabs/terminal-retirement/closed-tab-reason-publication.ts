import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { withLaterCloseReasons } from './closed-terminal-tab-records'

export type ClosedTabReasonPublisherHost = {
  getStore(): RuntimeStore | null
  getSession(worktreeId: string): WorkspaceSessionState | null
  getSnapshots(): ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  schedule(worktreeId: string): void
}

/** Closing an already exited tab changes no row, so nothing else would tell clients of it. */
export class ClosedTabReasonPublisher {
  constructor(private readonly host: ClosedTabReasonPublisherHost) {
    host.getStore()?.onWorkspaceSessionWritten?.(() => this.publishLaterReasons())
  }

  private publishLaterReasons(): void {
    for (const [worktreeId, snapshot] of this.host.getSnapshots()) {
      const next = withLaterCloseReasons(snapshot, () => this.host.getSession(worktreeId))
      if (next) {
        this.host.storeSnapshot(worktreeId, next)
        this.host.schedule(worktreeId)
      }
    }
  }
}
