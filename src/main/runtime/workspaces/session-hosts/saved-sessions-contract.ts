import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { MobileSessionSurfaceMembership } from '../../session-tabs/restoration/mobile-session-surface-membership'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type {
  ExactPersistedTerminalSurface,
  ExactTerminalSurface
} from '../persisted-surfaces/terminal-surface-identity'
import type { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'

/** The saved session of each workspace and the host partition that holds it. */
export type SavedSessions = {
  readonly workspaceSessions: RuntimeWorkspaceSessionController
  readonly sessionSurfaceMembership: MobileSessionSurfaceMembership
  readonly sessionPtyOwnership: SessionPtyOwnership

  hasExactPersistedTerminalSurfaceIdentity(expected: ExactPersistedTerminalSurface): boolean
  hasExactTerminalSurfaceIdentity(expected: ExactTerminalSurface): boolean
  findSessionHostId(worktreeId: string): WorkspaceSessionPartitionId | null
  /** Null for a moved workspace: its old rows would replace the server's tabs in a window. */
  layoutStreamHostIdOf(worktreeId: string): WorkspaceSessionPartitionId | null
  getTwinRepoRouteListingToken(): unknown
  /** The machine a workspace's terminals run on, which a session partition is not always. */
  findExecutionHostId(worktreeId: string): ExecutionHostId | null
  sessionHostIdOf(worktreeId: string): WorkspaceSessionPartitionId
  sessionHostIdsOfTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId[]
  sessionHostIdOfTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId
  /** Automatic restores re-lock a Windows leftover. A renamed checkout no longer owns this path. */
  isRemovingTabWorkspace(worktreeId: string, tabId: string): boolean
  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null
  getOwnWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null
  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void
  getKnownWorkspaceSessionWorktreeIds(): Set<string>
  getWorkspaceSessionHydrationTargets(
    includeAllPersistedWorktrees: boolean
  ): Map<string, WorkspaceSessionState>
  isLayoutPartitionExcluded(hostId: string): boolean
  refreshRetainedSourcePartitionExclusions(invalidate: (hostId: ExecutionHostId) => void): void
  commitWorkspaceSessionEdit(
    hostId: WorkspaceSessionPartitionId,
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void>
}

export type SavedSessionsDeps = {
  mainSurfaces: MainSurfaces
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost

  tabs: Late<
    SessionTabLists,
    'findPtyForMobileTerminalTab' | 'mobileSessionTabsByWorktree' | 'pairedRendererTerminals'
  >
}

/** What the runtime service offers its callers from here. */
export const SAVED_SESSIONS_API = [
  'getWorkspaceLabel',
  'getWorkspaceSessionForHost',
  'getWorkspaceSessionForWorktree',
  'readLocalSleepingAgentSessions',
  'setWorkspaceSessionForWorktree'
] as const
