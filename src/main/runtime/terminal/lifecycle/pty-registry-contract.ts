import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { WorkerRecovery } from '../../orchestration/workers/worker-recovery-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { MobileTerminals } from '../launch/mobile-terminals-contract'
import type { TerminalLaunches } from '../launch/terminal-launches-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { PtyHost } from './pty-host-contract'
import type { PtyPruning } from './pty-pruning-contract'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { PtyRegistrationBinding } from './registered-launches'
import type {
  PtyControllerInventory,
  PtyInventoryRefreshOptions
} from './runtime-pty-controller-contract'

/** Registers PTYs and keeps their records in step with the host's inventory. */
export type PtyRegistry = {
  registerPty(
    ptyId: string,
    worktreeId: string,
    connectionId?: string | null,
    binding?: PtyRegistrationBinding,
    isWsl?: boolean
  ): void
  restoreClientSessionOwnership(pty: RuntimePtyWorktreeRecord): void
  onPtyConnectedLive(ptyId: string): void
  /** Date changed inventory titles once so reconciliation cannot masquerade as new shell evidence. */
  recordPtyWorktree(
    ptyId: string,
    worktreeId: string,
    state?: Partial<
      Pick<
        RuntimePtyWorktreeRecord,
        | 'connected'
        | 'lastOutputAt'
        | 'tabId'
        | 'paneKey'
        | 'spawnPaneKey'
        | 'surfaceRecordedAtGraphSequence'
        | 'title'
        | 'connectionId'
        | 'runtimeSessionOwned'
        | 'isWsl'
        | 'wslDistro'
        | 'incarnationId'
        | 'agentSessionOwners'
        | 'worktreeInferredFromCwd'
      > & {
        preview: string
      }
    >
  ): RuntimePtyWorktreeRecord
  ensurePtyRecord(ptyId: string): RuntimePtyWorktreeRecord | null
  /** Synchronizes PTY tracking records with running daemon sessions, querying their foreground agent states. */
  refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number
  ): Promise<Set<string> | null>
  refreshRecordsWithInventory(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number,
    connectionId?: string | null,
    retryStale?: boolean,
    inventoryOptions?: PtyInventoryRefreshOptions
  ): Promise<PtyControllerInventory | null>
  refreshFloatingWorkspacePtyLiveness(): Set<string> | null
  onPtyWorkspaceAssigned(pty: RuntimePtyWorktreeRecord): void
}

export type PtyRegistryDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  launches: TerminalLaunches
  mobileTerminals: MobileTerminals
  recovery: WorkerRecovery
  sidebar: SidebarInputs
  pruning: PtyPruning
  restarts: PaneRestarts
}

/** What the runtime service offers its callers from here. */
export const PTY_REGISTRY_API = [
  'assertPtyRegistrationAllowed',
  'beginPtyRegistration',
  'cancelPendingPtyRegistration',
  'getTerminalLivenessVerdict',
  'isPtyRegistrationPending',
  'onPtySpawned',
  'registerPty'
] as const
