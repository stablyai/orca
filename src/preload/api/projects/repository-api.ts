import type { GitPushLease, GitPushTarget } from '../../../shared/worktree/types'
import type { GroupHookCheckResult } from '../../../shared/project/groups/project-group-hooks'
import type { RepoCreateFailure } from '../../../shared/repository/creation/repo-create-failure-copy'
import type {
  CloneTargetArgs,
  CloneTargetCheck,
  RepoCloneArgs
} from '../../../shared/git/clone/clone-target-check'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import type {
  NestedRepoScanResult,
  ProjectGroup,
  ProjectGroupUpdate,
  ProjectGroupMutation,
  ProjectGroupImportMode,
  ProjectGroupImportResult
} from '../../../shared/project/groups/project-group-types'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteArgs,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult,
  ProjectSecretDeclaration,
  ProjectUpdateArgs
} from '../../../shared/project/project-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../../shared/project/secrets/project-secret-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type {
  BaseRefDefaultResult,
  BaseRefSearchResult,
  Repo
} from '../../../shared/repository/repo-types'
import type { WslMovedProject } from '../../../shared/wsl-move/wsl-moved-project'
import type { HostRepoCatalogSeed } from '../../../shared/execution-host/host-repo-catalog-snapshot'
import type {
  ProjectOrderFileState,
  RecordProjectOrderFileResult
} from '#shared/project-order-file/canonical-project-order'

export type RepositoryApi = {
  list: () => Promise<Repo[]>
  /** Local projects a WSL host now owns: read-only, listed only for their existing chats. */
  listWslMoved: () => Promise<WslMovedProject[]>
  /** Saved WSL host project lists by environment id; desktop-only, never contacts a host. */
  listHostCatalogSnapshots: () => Promise<Record<string, HostRepoCatalogSeed>>
  add: (args: {
    path: string
    kind?: 'git' | 'folder'
    displayName?: string
  }) => Promise<{ repo: Repo; alreadyExisted?: boolean } | { error: string }>
  removeForHost: (args: { repoId: string; hostId: string }) => Promise<void>
  reorder: (args: { orderedIds: string[] }) => Promise<{ status: 'applied' | 'rejected' }>
  reorderForHost: (args: {
    orderedIds: string[]
    hostId: string
  }) => Promise<{ status: 'applied' | 'rejected' }>
  getProjectOrderFile?: () => Promise<ProjectOrderFileState>
  recordProjectOrderFile?: (args: {
    orderedKeys: string[]
  }) => Promise<RecordProjectOrderFileResult>
  onProjectOrderFileChanged?: (callback: (state: ProjectOrderFileState) => void) => () => void
  update: (args: {
    repoId: string
    hostId?: ExecutionHostId
    updates: Partial<
      Pick<
        Repo,
        | 'displayName'
        | 'badgeColor'
        | 'repoIcon'
        | 'upstream'
        | 'hookSettings'
        | 'editorFormatter'
        | 'worktreeBaseRef'
        | 'worktreeBasePath'
        | 'kind'
        | 'issueSourcePreference'
        | 'defaultJiraProject'
        | 'externalWorktreeVisibilityPromptDismissedAt'
        | 'externalWorktreeInboxBaselinePaths'
        | 'importedExternalWorktreePaths'
        | 'customWorktreeVisibilitySources'
        | 'worktreeVisibilitySourcePreferences'
        | 'projectGroupId'
        | 'forkSyncMode'
        | 'agentWorkspaceTrust'
      >
    > & {
      projectGroupOrder?: number | null
      externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
      agentWorktreeVisibility?: Repo['agentWorktreeVisibility'] | null
      sourceControlAi?: Repo['sourceControlAi'] | null
      externalWorktreeDiscoverySuppressedAt?: Repo['externalWorktreeDiscoverySuppressedAt'] | null
      hiddenAt?: Repo['hiddenAt'] | null
      ghAccount?: GhAccountBinding | null
      workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
      browserProfileId?: string | null
      setupAgentStartupPolicy?: SetupAgentStartupPolicy
      importedExternalWorktreePathsBase?: string[]
      forgottenWorktreePathsRestore?: string[]
    }
  }) => Promise<Repo>
  pickFolder: () => Promise<string | null>
  pickFolders: () => Promise<string[]>
  pickDirectory: () => Promise<string | null>
  clone: (args: RepoCloneArgs) => Promise<Repo>
  checkCloneTarget: (args: CloneTargetArgs) => Promise<CloneTargetCheck>
  cloneAbort: () => Promise<void>
  create: (args: {
    parentPath: string
    name: string
    kind: 'git' | 'folder'
  }) => Promise<{ repo: Repo } | RepoCreateFailure>
  isGitAvailable: () => Promise<boolean>
  getDefaultCreateProjectParent: () => Promise<string>
  onCloneProgress: (callback: (data: { phase: string; percent: number }) => void) => () => void
  getBaseRefDefault: (args: {
    repoId: string
    hostId?: ExecutionHostId
    wakeWslDistro?: boolean
  }) => Promise<BaseRefDefaultResult>
  searchBaseRefs: (args: {
    repoId: string
    query: string
    limit?: number
    hostId?: ExecutionHostId
    wakeWslDistro?: boolean
  }) => Promise<string[]>
  searchBaseRefDetails: (args: {
    wakeWslDistro?: boolean
    repoId: string
    query: string
    limit?: number
    hostId?: ExecutionHostId
  }) => Promise<BaseRefSearchResult[]>
  onChanged: (callback: () => void) => () => void
}

export type SetProjectSecretBindingArgs =
  | { projectId: string; name: string; kind: 'host-vault'; literalValue: string }
  | {
      projectId: string
      name: string
      kind: 'aws-secrets-manager'
      secretId: string
      jsonKey?: string
      region?: string
      profile?: string
    }
  | { projectId: string; name: string; kind: 'onepassword'; reference: string; account?: string }
  | { projectId: string; name: string; kind: 'host-env'; envVarName: string }

export type ProjectsApi = {
  list: () => Promise<Project[]>
  create: (args: ProjectCreateArgs) => Promise<Project>
  deleteStandalone: (args: { projectId: string }) => Promise<Project | null>
  update: (args: ProjectUpdateArgs) => Promise<Project | null>
  getMultiRepoStatus: (args: {
    worktreeId?: string
    memberRootPath?: string
    workspaceRoot: string
    explicitMembers?: TaskFolderMemberCheckout[]
    discoverNested?: boolean
    maxDepth?: number
    ignoreRelativePaths?: string[]
    wakeWslDistro?: boolean
  }) => Promise<MultiRepoWorkspaceStatusSnapshot>
  listSecretBindings: (args: { projectId: string }) => Promise<ProjectSecretBindingSummary[]>
  setSecretBinding: (args: SetProjectSecretBindingArgs) => Promise<ProjectSecretBindingSummary>
  deleteSecretBinding: (args: { projectId: string; name: string }) => Promise<boolean>
  probeMemberPath: (args: { path: string }) => Promise<{
    path: string
    displayName: string
    kind: 'git' | 'folder'
    gitRemoteIdentity?: { canonicalKey: string; remoteName: string; remoteUrl: string }
  }>
  checkSecretsReadiness: (args: {
    projectId: string
    declarations: ProjectSecretDeclaration[]
    fresh?: boolean
  }) => Promise<{
    ready: boolean
    entries: ProjectSecretCheckEntry[]
    protectionGap: string | null
  }>
  commitCompanionMember: (args: {
    worktreeId: string
    memberRootPath: string
    message: string
    selectedPaths?: string[]
    expectedStatus?: string
    stageAllIfIndexEmpty?: boolean
  }) => Promise<{ commitHash: string; committedStagedOnly: boolean; statusToken?: string }>
  pushCompanionMember: (args: {
    pushTarget?: GitPushTarget
    forceWithLease?: boolean | GitPushLease
    setUpstream?: boolean
    expectedStatus?: string
    worktreeId: string
    memberRootPath: string
  }) => Promise<{ branch: string; remote: string; compareUrl: string | null }>
  getCompanionFileDiff: (args: {
    worktreeId: string
    memberRootPath: string
    filePath: string
    untracked?: boolean
    wakeWslDistro?: boolean
  }) => Promise<{ diff: string }>
  listHostSetups: () => Promise<ProjectHostSetup[]>
  createHostSetup: (args: ProjectHostSetupCreateArgs) => Promise<ProjectHostSetupCreateResult>
  setupExistingFolder: (args: ProjectHostSetupExistingFolderArgs) => Promise<ProjectHostSetupResult>
  updateHostSetup: (args: ProjectHostSetupUpdateArgs) => Promise<ProjectHostSetupUpdateResult>
  deleteHostSetup: (args: ProjectHostSetupDeleteArgs) => Promise<ProjectHostSetupDeleteResult>
}

export type ProjectGroupsApi = {
  checkHooks: (args: { groupId: string; background?: boolean }) => Promise<GroupHookCheckResult>
  list: () => Promise<ProjectGroup[]>
  create: (args: {
    name: string
    parentPath?: string | null
    connectionId?: string | null
    parentGroupId?: string | null
    createdFrom?: ProjectGroup['createdFrom']
  }) => Promise<ProjectGroup>
  update: (args: { groupId: string; updates: ProjectGroupUpdate }) => Promise<ProjectGroup | null>
  updateMany: (args: {
    mutations: readonly ProjectGroupMutation[]
  }) => Promise<ProjectGroup[] | null>
  delete: (args: { groupId: string }) => Promise<boolean>
  upgradeToMultiRepoProject: (args: { groupId: string }) => Promise<{
    upgraded: boolean
    projectId?: string
    repoId?: string
    migratedWorktreeIds?: readonly (readonly [string, string])[]
    sessionRekeyFailed?: boolean
  }>
  moveProject: (args: {
    projectId: string
    groupId: string | null
    order?: number
    hostId?: string
  }) => Promise<Repo | null>
  scanNested: (args: {
    path: string
    connectionId?: string
    scanId?: string
    options?: Record<string, unknown>
  }) => Promise<NestedRepoScanResult>
  cancelNestedScan: (args: { scanId: string }) => Promise<boolean>
  onNestedScanProgress: (
    callback: (data: { scanId: string; scan: NestedRepoScanResult }) => void
  ) => () => void
  importNested: (args: {
    parentPath: string
    groupName: string
    projectPaths: string[]
    connectionId?: string
    scanId?: string
    mode: ProjectGroupImportMode
  }) => Promise<ProjectGroupImportResult>
}
