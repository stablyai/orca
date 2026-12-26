import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { ExpiredSshPaneLeases } from '../../session-lifecycle/projection/expired-ssh-pane-leases'
import type { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import type { ClosingPtyFence } from '../../session-tabs/terminal-retirement/closing-pty-fence'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { StartupPrompts } from '../../workspaces/startup/startup-prompts-contract'
import type { LiveTerminalPlacementPorts } from '../adoption/unshown-live-terminal-placement'
import type { PtyExecutionContexts } from '../launch/pty-execution-contexts'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { TerminalQueries } from '../query/terminal-queries-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { ProjectTerminalSpawnAdmission } from '../stop/project-terminal-spawn-admission'
import type { WorktreeTerminalLeases } from '../stop/worktree-terminal-leases'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { DaemonLaunchNotes } from './daemon-launch-note'
import type { EndpointReattachWait } from './endpoint-reattach-wait'
import type { MainDaemonAttachments } from './main-daemon-attachments'
import type { PtyExitListeners } from './pty-exit-listeners'
import type { PtyLiveness } from './pty-liveness'
import type { PtyPruning } from './pty-pruning-contract'
import type { PtyRegistrationClaims } from './pty-registration-claims'
import type { PtyRegistry } from './pty-registry-contract'
import type {
  PtyControllerInventory,
  PtyInventoryRefreshOptions,
  RuntimePtyController
} from './runtime-pty-controller-contract'

/** The connection to whatever runs the terminals, and whether each PTY is alive. */
export type PtyHost = {
  readonly terminalLeases: WorktreeTerminalLeases
  readonly ptyControllerGeneration: number
  readonly ptyController: RuntimePtyController | null
  readonly ptyLiveness: PtyLiveness
  readonly ptyRegistrationClaims: PtyRegistrationClaims
  readonly closingPtys: ClosingPtyFence
  readonly mainDaemonAttachments: MainDaemonAttachments
  readonly expiredSshPaneLeases: ExpiredSshPaneLeases
  readonly ptyExitListeners: PtyExitListeners
  readonly daemonLaunchNotes: DaemonLaunchNotes
  readonly ptyExecutionContexts: PtyExecutionContexts
  readonly endpointReattachWait: EndpointReattachWait
  readonly projectSpawnAdmission: ProjectTerminalSpawnAdmission

  /** Unlike clearPtyStopRequest, does not refresh the sidebar. */
  forgetPtyStopRequest(ptyId: string): void
  wslDistroOf(ptyId: string): string | undefined
  /** A local WSL terminal: its guest can't use this host's file paths as written. */
  isLocalWslPty(ptyId: string): boolean
  setWslDistro(ptyId: string, distro: string): void
  forgetWslDistro(ptyId: string): void
  refreshEveryWorkspaceInventory(): ReturnType<LiveTerminalPlacementPorts['refreshInventory']>
  hasOwnedPtyCandidate: SessionPtyOwnership['worktreeHasCandidate']
  recentlyExpiredSshTabIds(): ReturnType<ExpiredSshPaneLeases['collectTabIdsByWorktree']>
  markPtyLivenessUnverifiable(ptyId: string, reason: string): void
  markPtyLivenessLive(ptyId: string, observedNoLaterThan?: number): void
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  isPtyKnownExited(ptyId: string): boolean
  subscribeToPtyExit(ptyId: string, listener: () => void): () => void
  waitForPtyExitRecord(ptyId: string, timeoutMs: number): Promise<boolean>
  markPtyStopRequested(ptyId: string, source?: 'operator'): void
  /** A stop that failed or was refused: the PTY runs on, so nothing may read it as closing. */
  clearPtyStopRequest(ptyId: string): void
  isPtyStopRequested(ptyId: string): boolean
  invalidateInventory(ptyId: string, connectionId?: string | null): void
  isKnownUnattachedLocalDaemonPty(ptyId: string): boolean
  getTerminalSize(ptyId: string): {
    cols: number
    rows: number
  } | null
  readControllerInventory(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number,
    connectionId?: string | null,
    retryStale?: boolean,
    inventoryOptions?: PtyInventoryRefreshOptions
  ): Promise<PtyControllerInventory | null>
}

export type PtyHostDeps = {
  mainSurfaces: MainSurfaces
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents

  sessions: Late<SavedSessions, 'sessionPtyOwnership'>
  screens: Late<
    HeadlessScreens,
    'headlessReplacement' | 'headlessRetention' | 'headlessTerminals' | 'prefersProviderSnapshot'
  >
  agents: Late<PaneAgents, 'ptyForegroundAgent' | 'readLaunchedAgentForeground'>
  tabs: Late<SessionTabLists, 'getMobileTerminalPaneKey' | 'mobileSessionTabsByWorktree'>
  queries: Late<TerminalQueries, 'restoredTerminals'>
  startupPrompts: Late<StartupPrompts, 'watchLaunchComposer'>
  workers: Late<AgentWorkers, 'recheckHookAgentPresenceForPty' | 'workerExitProof'>
  sidebar: Late<SidebarInputs, 'sidebarFacts'>
  pruning: Late<PtyPruning, 'pruneDisconnectedPtyRecords' | 'resetStateLeftByExitedProcess'>
  registry: Late<
    PtyRegistry,
    'recordPtyWorktree' | 'refreshFloatingWorkspacePtyLiveness' | 'refreshRecordsWithInventory'
  >
}

/** What the runtime service offers its callers from here. */
export const PTY_HOST_API = [
  'acquireWorktreeTerminalSpawn',
  'clearPtyStopRequest',
  'getPtyLivenessVerdict',
  'getTerminalSize',
  'hasLocalAgentPty',
  'inspectTerminalProcessIncarnationLiveness',
  'isLocalWslPty',
  'isPtyStopRequested',
  'markPtyLivenessLive',
  'markPtyLivenessUnverifiable',
  'markPtyStopRequested',
  'recordInProcessPtyExit',
  'setLocalPtyProviderStartupAwaiter',
  'setPtyController',
  'subscribeToPtyExit',
  'terminalUpdateAdmission',
  'waitForPtyExitRecord'
] as const
