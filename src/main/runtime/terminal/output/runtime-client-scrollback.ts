import type { SessionReadTerminalScrollbackResult } from '../../../../shared/rpc-contract/session-tabs/session-terminal-scrollback-params'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  readHostTerminalScrollback,
  type HostTerminalScrollbackReadRequest
} from './host-terminal-scrollback-read'

export type RuntimeClientScrollbackHost = {
  getStore(): RuntimeStore | null
  resolveWorkspaceSelector(selector: string): Promise<{ id: string }>
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
}

export class RuntimeClientScrollback {
  constructor(private readonly host: RuntimeClientScrollbackHost) {}

  /** A migrated pane's stored scrollback, for a client whose own copy is gone or never existed. */
  async read(
    request: HostTerminalScrollbackReadRequest
  ): Promise<SessionReadTerminalScrollbackResult> {
    const store = this.host.getStore()
    const sessions = store?.parts?.sessions
    const readSnapshot = sessions?.readTerminalScrollbackSnapshotAsync
    const statSnapshotSize = sessions?.statTerminalScrollbackSnapshotSize
    if (!store || !readSnapshot || !statSnapshotSize) {
      throw new Error('runtime_unavailable')
    }
    return readHostTerminalScrollback(
      {
        resolveWorktreeId: async (selector) =>
          (await this.host.resolveWorkspaceSelector(selector)).id,
        getWorkspaceSession: (worktreeId) => this.host.getWorkspaceSession(worktreeId),
        statSnapshotSize: (ref) => statSnapshotSize.call(sessions, ref),
        readSnapshot: (ref) => readSnapshot.call(sessions, ref)
      },
      request
    )
  }
}
