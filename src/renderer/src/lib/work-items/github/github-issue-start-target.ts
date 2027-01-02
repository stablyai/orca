import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import type { ExecutionHostRegistryEntry } from '#shared/execution-host/execution-host-registry-entry'
import { getNewWorkspaceDialogEligibleRepos } from '#shared/new-workspace/new-workspace-dialog-repo'
import { isRepoHiddenFromProjects, pickerRepos } from '#shared/project/catalog/hidden-projects'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  normalizeDefaultGitHubIssueRepoId,
  resolveGitHubWorkItemStartRepo
} from '#shared/work-items/default-github-issue-project'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import { buildComposerHosts } from '@/lib/workspace/creation/new-workspace-composer-hosts'
import {
  getRepoWorkspaceCreationTargetHint,
  type WorkspaceCreationTargetHint
} from '@/lib/workspace/creation/project-host-workspace-target'
import {
  resolveRepoExecutionHostPlatform,
  resolveRepoExecutionHostTarget
} from '@/runtime/hosts/platform/execution-host-facts'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'

type GitHubStartWorkItem = {
  type: 'issue' | 'pr'
  number: number
  repoId: string
  repoHostId?: ExecutionHostId
  url?: string | null
}

type GitHubStartSettings = Pick<
  GlobalSettings,
  'defaultGitHubIssueRepoId' | 'defaultWorktreeHostId'
> | null

type DirectStartHostFactsState = Pick<AppState, 'sshConnectionStates' | 'sshStateByEnvironment'>

const EMPTY_DIRECT_START_HOST_FACTS: DirectStartHostFactsState = {
  sshConnectionStates: new Map(),
  sshStateByEnvironment: new Map()
}

function isComposerHostLaunchAvailable(host: Pick<ExecutionHostRegistryEntry, 'health'>): boolean {
  return host.health === 'local' || host.health === 'available'
}

export function getComposerActionableHostIds(
  state: Pick<
    AppState,
    'repos' | 'settings' | 'sshTargetLabels' | 'sshConnectionStates' | 'runtimeEnvironments'
  >,
  runtimeStatusByEnvironmentId: RuntimeStatuses = readRuntimeStatuses()
): ReadonlySet<ExecutionHostId> {
  return new Set(
    buildComposerHosts(state, runtimeStatusByEnvironmentId)
      .filter(isComposerHostLaunchAvailable)
      .map((host) => host.id)
  )
}

function isDirectStartRepoHostLaunchable(
  repo: Repo,
  hostFactsState: DirectStartHostFactsState,
  runtimeStatusByEnvironmentId: RuntimeStatuses
): boolean {
  const executionHostId = getRepoExecutionHostId(repo)
  if (!ipcOrRuntimeTargetForHostId(executionHostId)) {
    return false
  }
  const target = resolveRepoExecutionHostTarget(repo)
  if (target.nestedSshTargetId) {
    return false
  }
  // Direct SSH worktree creation serves connected folder projects, but refuses Git repos (SshHostNotServedError).
  if (
    target.host?.kind === 'ssh' &&
    (!isFolderRepo(repo) ||
      hostFactsState.sshConnectionStates.get(target.host.targetId)?.status !== 'connected')
  ) {
    return false
  }
  if (target.host?.kind === 'runtime') {
    const entry = runtimeHostStatusEntry(runtimeStatusByEnvironmentId, target.host.environmentId)
    if (runtimeHostContactForEntry(entry).verdict !== 'live') {
      return false
    }
  }
  const fact = resolveRepoExecutionHostPlatform(
    hostFactsState,
    runtimeStatusByEnvironmentId,
    repo,
    () => undefined
  )
  return fact.kind === 'known'
}

export function resolveGitHubWorkItemComposerStartTarget(args: {
  item: GitHubStartWorkItem
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  settings?: GitHubStartSettings
  actionableHostIds?: ReadonlySet<ExecutionHostId>
}): {
  initialRepoId: string
  initialWorkspaceTarget: WorkspaceCreationTargetHint | undefined
} {
  const { initialRepoId, defaultRepo } = resolveGitHubWorkItemStartRepo({
    item: args.item,
    defaultGitHubIssueRepoId: args.settings?.defaultGitHubIssueRepoId,
    repos: args.repos,
    projectHostSetups: args.projectHostSetups,
    actionableHostIds: args.actionableHostIds,
    preferredHostId: normalizeDefaultWorktreeHostId(args.settings?.defaultWorktreeHostId)
  })
  return {
    initialRepoId,
    initialWorkspaceTarget: defaultRepo
      ? getRepoWorkspaceCreationTargetHint(defaultRepo, args.projectHostSetups)
      : undefined
  }
}

export function resolveGitHubWorkItemDirectStartRepoId(args: {
  item: GitHubStartWorkItem
  repos: readonly Repo[]
  projectHostSetups: readonly ProjectHostSetup[]
  settings?: GitHubStartSettings
  hostFactsState?: DirectStartHostFactsState
  runtimeStatusByEnvironmentId?: RuntimeStatuses
}): string {
  const { defaultRepo } = resolveGitHubWorkItemStartRepo({
    item: args.item,
    defaultGitHubIssueRepoId: args.settings?.defaultGitHubIssueRepoId,
    repos: args.repos,
    projectHostSetups: args.projectHostSetups,
    preferredHostId: normalizeDefaultWorktreeHostId(args.settings?.defaultWorktreeHostId)
  })
  // Direct launch requires a single repo row owner and a launch-ready host; otherwise fall back to the issue's repo.
  if (
    defaultRepo &&
    args.repos.filter((repo) => repo.id === defaultRepo.id).length === 1 &&
    isDirectStartRepoHostLaunchable(
      defaultRepo,
      args.hostFactsState ?? EMPTY_DIRECT_START_HOST_FACTS,
      args.runtimeStatusByEnvironmentId ?? readRuntimeStatuses()
    )
  ) {
    return defaultRepo.id
  }
  return args.item.repoId
}

export type DefaultGitHubIssueProjectOption = {
  repo: Repo
  hostId: ExecutionHostId
  duplicateDisplayName: boolean
}

type DefaultGitHubIssueProjectOptionsModel = {
  options: DefaultGitHubIssueProjectOption[]
  unavailableSavedRepo: { id: string; displayName: string | null } | null
}

export function buildDefaultGitHubIssueProjectOptions(args: {
  repos: readonly Repo[]
  savedRepoId: unknown
}): DefaultGitHubIssueProjectOptionsModel {
  const eligible = getNewWorkspaceDialogEligibleRepos(args.repos)
  const visible = pickerRepos(eligible)
  const dedupedById = new Map<string, Repo>()
  for (const repo of visible) {
    const existing = dedupedById.get(repo.id)
    if (!existing || getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      dedupedById.set(repo.id, repo)
    }
  }
  const sortedRepos = [...dedupedById.values()].sort(
    (a, b) => compareDisplayName(a.displayName, b.displayName) || a.path.localeCompare(b.path)
  )
  const nameCounts = new Map<string, number>()
  for (const repo of sortedRepos) {
    const key = repo.displayName.toLowerCase()
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }
  const options: DefaultGitHubIssueProjectOption[] = sortedRepos.map((repo) => ({
    repo,
    hostId: getRepoExecutionHostId(repo),
    duplicateDisplayName: (nameCounts.get(repo.displayName.toLowerCase()) ?? 0) > 1
  }))

  const normalizedSavedId = normalizeDefaultGitHubIssueRepoId(args.savedRepoId)
  if (!normalizedSavedId || dedupedById.has(normalizedSavedId)) {
    return { options, unavailableSavedRepo: null }
  }
  const unavailableMatch = args.repos.find(
    (repo) => repo.id === normalizedSavedId && isRepoHiddenFromProjects(repo)
  )
  return {
    options,
    unavailableSavedRepo: {
      id: normalizedSavedId,
      displayName: unavailableMatch?.displayName ?? null
    }
  }
}
