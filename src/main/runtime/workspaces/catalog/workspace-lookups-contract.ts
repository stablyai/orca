import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { RepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claim-types'
import type { CrossStoreWorkspaceLineage, WorkspaceLineage } from '#shared/worktree/lineage-types'
import type {
  DetectedWorktreeListResult,
  WorkspaceAttachment,
  Worktree
} from '#shared/worktree/types'
import type { WorktreeVisibilitySourceMatcher } from '#shared/worktree/visibility/visibility-source-matcher'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { Late } from '../../parts/late'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { WorkspaceIdentityHostHint } from '../../window-ownership/workspace-identity-resolution'
import type { RuntimeWorkspaceSelection } from '../runtime-workspace-selection'
import type { SavedSessions } from '../session-hosts/saved-sessions-contract'
import type { WorkspaceSelectorLookup } from '../workspace-selector-lookup'
import type { RepoWorktreeScans } from './repo-worktree-scans'
import type { ResolvedWorktreeCatalog } from './resolved-worktree-catalog'
import type { RuntimeManagedWorktreeQueries } from './runtime-managed-worktree-queries'
import type { RuntimeRepoSelector } from './runtime-repo-selector'
import type {
  ResolvedWorktreeSnapshot,
  RuntimeResolvedWorktreeCache
} from './runtime-resolved-worktree-cache'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from './scoped-worktree-row-resolution'
import type { GitWorktreeSelectorOptions } from './workspace-selector-candidates'

/** Resolves repositories, worktrees and workspace selectors. */
export type WorkspaceLookups = {
  readonly resolvedWorktrees: RuntimeResolvedWorktreeCache
  readonly repoScans: RepoWorktreeScans
  readonly worktreeCatalog: ResolvedWorktreeCatalog
  readonly workspaceSelectors: WorkspaceSelectorLookup
  readonly workspaceSelection: RuntimeWorkspaceSelection
  readonly managedWorktreeQueries: RuntimeManagedWorktreeQueries

  resolveWorkspaceSelector: RuntimeWorkspaceSelection['resolve']
  resolveRuntimeWorkspacePath(workspaceId: string): Promise<string>
  createRuntimeWorkspacePathResolver(): (workspaceId: string) => Promise<string | null>
  listRepos(): Repo[]
  listResolvedWorktrees(): Promise<ResolvedWorktree[]>
  listResolvedWorktreeSnapshot(): Promise<ResolvedWorktreeSnapshot>
  getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  invalidateResolvedWorktreeCache(): void
  invalidateWorktreeScanCacheForRepo(repoId: string): void
  invalidateWorktreeCatalog(repoId: string): void
  resolveGitWorktreeSelector(
    selector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads,
    options?: GitWorktreeSelectorOptions
  ): Promise<ResolvedWorktree>
  resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo>
  invalidateSshWorktreeScanCache(targetId: string): void
  resolveWorkspaceIdentity(
    worktreeId: string,
    hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null
  ): WorkspaceIdentity
  visibleResolvedWorktreeSnapshot(
    snapshot: ResolvedWorktreeSnapshot,
    sourceDefaultsSupported?: boolean,
    includeSidebarHidden?: boolean
  ): ResolvedWorktreeSnapshot
  isWorkspaceNotificationMuted(workspaceId: string): boolean
  resolveHostedReviewTarget(args: { repoSelector: string; worktreeSelector?: string }): Promise<{
    repo: Repo
    repoPath: string
  }>
  getHostedReviewExecutionOptions(
    repo: Repo,
    admissionTier?: GitAdmissionTier
  ):
    | {
        localGitExecOptions: {
          admissionTier?: GitAdmissionTier | undefined
          wslDistro?: string
          ghAccount?: Repo['ghAccount']
        }
      }
    | undefined
  getLocalGitExecutionOptionArgs(repo: Repo): [] | [LocalProjectGhExecOptions]
  getAgentLaunchPlatformForWorkspace(
    scope: Pick<TerminalWorkspaceLaunchScope, 'repo' | 'path'> & {
      connectionId?: string | null
    }
  ): NodeJS.Platform
  resolveKnownWorkspaceFileTarget(
    absolutePath: string,
    executionHostId: ExecutionHostId
  ): Promise<{
    relativePath: string
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  } | null>
  listDetectedWorktreesForResolvedRepo(
    repo: Repo,
    sourceDefaultsSupported?: boolean,
    acceptRepoCatalogKind?: boolean
  ): Promise<DetectedWorktreeListResult>
  resolveRepoSelectorForConnection(
    repoSelector: string,
    connectionId?: string | null
  ): Promise<Repo>
  isRuntimeWorktreeVisible(
    worktree: Worktree,
    worktreeVisibilitySourceMatcher?: WorktreeVisibilitySourceMatcher,
    sourceDefaultsSupported?: boolean,
    providedSettings?: ReturnType<RuntimeStore['getSettings']>,
    repoLookup?: RepoRowExecutionHostLookup<Repo>
  ): boolean
  buildRuntimeVisibilitySourceMatchersByRepoId(
    worktrees: readonly Worktree[],
    sourceDefaultsSupported?: boolean,
    providedSettings?: ReturnType<RuntimeStore['getSettings']>
  ): Map<string, WorktreeVisibilitySourceMatcher>
  showManagedWorktree(
    selector: string,
    requiredHostId?: ExecutionHostId,
    options?: { matchFolders?: boolean; excludeHiddenOrcadSources?: boolean }
  ): Promise<
    ResolvedWorktree & {
      linkedItems: WorkspaceAttachment[]
      workspaceLineage: WorkspaceLineage | null
      crossStoreLineage?: CrossStoreWorkspaceLineage
    }
  >
  /** `reads`: one batch's owner-repo reads, so its lookups read each repo once. */
  showManagedTerminalWorkspace(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree>
  resolveFloatingWorkspacePath(): Promise<string>
  floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree
  folderWorkspaceToResolvedWorktree(folderWorkspace: FolderWorkspace): ResolvedWorktree
  resolveTerminalWorkspaceLaunchScope(
    selector: string,
    createdWorktree?: Worktree,
    options?: {
      wslUserAct?: boolean
      readOnly?: boolean
    },
    resolvedWorktree?: ResolvedWorktree,
    resolvedFolder?: FolderWorkspace
  ): Promise<TerminalWorkspaceLaunchScope>
  getValidatedExplicitWorktreeIdSelector(selector: string | undefined): string | null
  /** Keeps host-owned session keys intact; accepts one path alias and rejects ambiguous matches. */
  getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null
  resolveProjectRuntimeForWorktree(
    worktreeId: string | null | undefined
  ): ProjectExecutionRuntimeResolution | undefined
}

export type WorkspaceLookupsDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords

  events: Late<RuntimeEvents, 'notifyWorktreesChanged'>
  sessions: Late<SavedSessions, 'findSessionHostId' | 'getOwnWorkspaceSessionForWorktree'>
  tabs: Late<SessionTabLists, 'mobileSessionTabsByWorktree'>
  commands: Late<RuntimeCommands, 'runtimeFileTargets' | 'workspaceFileTargets'>
}

/** What the runtime service offers its callers from here. */
export const WORKSPACE_LOOKUPS_API = [
  'createRuntimeWorkspacePathResolver',
  'detectProjectLaunchContext',
  'findWorkspaceReferences',
  'getExplicitSessionWorktreeIdSelector',
  'getKnownWorktreeIdForPty',
  'invalidateResolvedWorktreeCache',
  'invalidateSshWorktreeScanCache',
  'invalidateWorktreeCatalog',
  'invalidateWorktreeScanCacheForRepo',
  'isWorkspaceNotificationMuted',
  'listCrossStoreLineage',
  'listDetectedManagedWorktrees',
  'listManagedWorktrees',
  'listRepos',
  'listRetiredWorktreeNames',
  'listVisibleRepos',
  'listWorkspaceReferences',
  'peekPublishedWorkspaceFileTarget',
  'readAgentWorkerWorkspaces',
  'readAgentWorkspaceSet',
  'repoScans',
  'resolveAgentDetectionHost',
  'resolveManagedFolderWorkspace',
  'resolveManagedTerminalWorkspaceTarget',
  'resolveProjectRuntimeForWorktree',
  'resolveRuntimeWorkspacePath',
  'resolveTerminalWorkspaceLaunchScope',
  'resolveWorkspaceIdentity',
  'showManagedTerminalWorkspace',
  'showManagedWorktree',
  'showTerminalWorkspaceLaunchScope',
  'worktreeCatalog'
] as const
