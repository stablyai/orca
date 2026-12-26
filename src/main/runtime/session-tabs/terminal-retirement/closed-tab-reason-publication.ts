import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { withLaterCloseReasons } from './closed-terminal-tab-records'

type ClosedTabReasonHost = {
  getStore(): RuntimeStore | null
  getSession(worktreeId: string): WorkspaceSessionState | null
  getSnapshots(): ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  schedule(worktreeId: string): void
}

/** Closing an already exited tab changes no row, so nothing else would tell clients of it. */
export function publishLaterCloseReasons(host: ClosedTabReasonHost): void {
  host.getStore()?.onWorkspaceSessionWritten?.(() => {
    for (const [worktreeId, snapshot] of host.getSnapshots()) {
      const next = withLaterCloseReasons(snapshot, () => host.getSession(worktreeId))
      if (next) {
        host.storeSnapshot(worktreeId, next)
        host.schedule(worktreeId)
      }
    }
  })
}
