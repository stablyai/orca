import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RemoteTerminalCreates } from './remote-terminal-creates'
import type { LivePtyHandle } from '../identity/terminal-handle-records'
import type { SpawnedTerminalsHost } from './spawned-terminals'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'
import type { OrphanPtyStopHost } from '../recovery/layout-command-pane-starts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

export type OwnedMobileTerminalsHost = {
  resolveLaunchScope: ResolveTerminalLaunchScope
  createTerminal(selector: string, opts: TerminalCreateOptions): Promise<RuntimeTerminalCreate>
  dedupeCreate: RemoteTerminalCreates['dedupe']
  getLivePty(handle: string): LivePtyHandle | null
  registerPty: SpawnedTerminalsHost['registerPty']
  paneOfPty(pty: RuntimePtyWorktreeRecord): PtyPane
  getManualTitle(pty: RuntimePtyWorktreeRecord): string | null
  getOrphanStopHost(): OrphanPtyStopHost
}

/** The tab lists the created terminal joins. */
export type OwnedMobileTerminalTabLists = {
  mainStoresLayout(): boolean
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot
  /** Sends the stored list to its subscribers and returns what they get. */
  publish(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsResult
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
}
