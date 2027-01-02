import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getRepoExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  projectHostSetupProjectionFromRepos
} from '#shared/project/host-setup/project-host-setup-projection'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { findSoleHostCopy } from '#shared/worktree/host-qualified-identity'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  resolveLegacyWorkspaceCreationTarget,
  sameExecutionHostId
} from './project-host-workspace-target-legacy'

export type WorkspaceCreationTarget = {
  projectId: string
  hostId: ExecutionHostId
  projectHostSetupId: string
  repoId: string
  repo: Repo
  setup: ProjectHostSetup
}

export type WorkspaceCreationTargetHint = Pick<WorkspaceCreationTarget, 'projectId' | 'hostId'> & {
  projectHostSetupId?: string | null
}

export function getRepoWorkspaceCreationTargetHint(
  repo: Repo,
  projectHostSetups: readonly ProjectHostSetup[]
): WorkspaceCreationTargetHint {
  const hostId = getRepoExecutionHostId(repo)
  const setup = projectHostSetups.find(
    (candidate) => candidate.repoId === repo.id && sameExecutionHostId(candidate.hostId, hostId)
  )
  return {
    projectId: setup?.projectId ?? getProjectIdentityKey(repo),
    hostId,
    ...(setup ? { projectHostSetupId: setup.id } : {})
  }
}

export type WorkspaceCreationTargetResolution =
  | { status: 'ready'; target: WorkspaceCreationTarget }
  | {
      status: 'unavailable'
      reason:
        | 'no-eligible-repo'
        | 'project-not-found'
        | 'project-not-set-up-on-host'
        | 'project-has-no-ready-setup'
        | 'setup-not-found'
        | 'setup-not-ready'
    }

type ProjectHostWorkspaceTargetInput = {
  eligibleRepos: readonly Repo[]
  projects?: readonly Project[]
  projectHostSetups?: readonly ProjectHostSetup[]
  draftRepoId?: string | null
  initialRepoId?: string | null
  activeRepoId?: string | null
  projectId?: string | null
  hostId?: ExecutionHostId | null
  projectHostSetupId?: string | null
  projectHostSetupHostId?: ExecutionHostId | null
  focusedHostScope?: ExecutionHostScope | null
  /** Soft default host (e.g. defaultWorktreeHostId); falls back cleanly when unavailable for a project. */
  preferredHostId?: ExecutionHostId | null
  /** Host of the currently active workspace, used to disambiguate cross-host duplicate repo IDs. */
  activeHostId?: ExecutionHostId | null
  actionableHostIds?: ReadonlySet<ExecutionHostId>
}

type ProjectSetupModel = {
  projects: readonly Project[]
  setups: readonly ProjectHostSetup[]
}

function getProjectSetupModel({
  eligibleRepos,
  projects,
  projectHostSetups
}: Pick<
  ProjectHostWorkspaceTargetInput,
  'eligibleRepos' | 'projects' | 'projectHostSetups'
>): ProjectSetupModel | null {
  if (projects?.length || projectHostSetups?.length) {
    return {
      projects: projects ?? [],
      setups: projectHostSetups ?? []
    }
  }
  if (eligibleRepos.length === 0) {
    return null
  }
  const projection = projectHostSetupProjectionFromRepos(eligibleRepos)
  return {
    projects: projection.projects,
    setups: projection.setups
  }
}

function isReadySetup(setup: ProjectHostSetup): boolean {
  return setup.setupState === 'ready'
}

function createTarget(
  setup: ProjectHostSetup,
  reposById: ReadonlyMap<string, readonly Repo[]>
): WorkspaceCreationTarget | null {
  const candidates = reposById.get(setup.repoId) ?? []
  const repo =
    candidates.find((candidate) => getRepoExecutionHostId(candidate) === setup.hostId) ??
    (candidates.length === 1 ? candidates[0] : null)
  if (!repo) {
    return null
  }
  return {
    projectId: setup.projectId,
    hostId: setup.hostId,
    projectHostSetupId: setup.id,
    repoId: setup.repoId,
    repo,
    setup
  }
}

function findReadySetupTarget(
  setups: readonly ProjectHostSetup[],
  reposById: ReadonlyMap<string, readonly Repo[]>,
  predicate: (setup: ProjectHostSetup) => boolean
): WorkspaceCreationTarget | null {
  for (const setup of setups) {
    if (!isReadySetup(setup) || !predicate(setup)) {
      continue
    }
    const target = createTarget(setup, reposById)
    if (target) {
      return target
    }
  }
  return null
}

type SetupCandidates = {
  all: readonly ProjectHostSetup[]
  /** The setups on hosts this window can act on. */
  actionable: readonly ProjectHostSetup[]
  reposById: ReadonlyMap<string, readonly Repo[]>
}

type UnavailableReason = Extract<
  WorkspaceCreationTargetResolution,
  { status: 'unavailable' }
>['reason']

const unavailable = (reason: UnavailableReason): WorkspaceCreationTargetResolution => ({
  status: 'unavailable',
  reason
})

const readyOr = (
  target: WorkspaceCreationTarget | null,
  reason: UnavailableReason
): WorkspaceCreationTargetResolution => (target ? { status: 'ready', target } : unavailable(reason))

function groupReposById(repos: readonly Repo[]): Map<string, Repo[]> {
  const reposById = new Map<string, Repo[]>()
  for (const repo of repos) {
    const sameId = reposById.get(repo.id) ?? []
    sameId.push(repo)
    reposById.set(repo.id, sameId)
  }
  return reposById
}

/** One exact setup was chosen: that checkout or nothing, never a sibling. */
function resolveChosenSetup(
  setupId: string,
  { hostId, projectHostSetupHostId, actionableHostIds }: ProjectHostWorkspaceTargetInput,
  { all, actionable, reposById }: SetupCandidates
): WorkspaceCreationTargetResolution {
  const isActionable = (setup: ProjectHostSetup): boolean =>
    !actionableHostIds || actionableHostIds.has(setup.hostId)
  const copies = all.filter((entry) => entry.id === setupId)
  const setupHostId = projectHostSetupHostId ?? (copies.length > 1 ? hostId : null)
  // Unnamed: only actionable copies compete, so a lone runnable host still resolves.
  const setup = findSoleHostCopy(
    copies.filter((entry) => (setupHostId ? entry.hostId === setupHostId : isActionable(entry))),
    (entry) => entry.hostId
  )
  // Exact setup selection must fail closed; a sibling host would run files/agents somewhere the user never chose.
  if (!setup || !isActionable(setup)) {
    return unavailable('setup-not-found')
  }
  if (!isReadySetup(setup)) {
    return unavailable('setup-not-ready')
  }
  // Canonicalize legacy same-checkout duplicates to the first setup; a distinct same-host checkout is its own target.
  const checkoutPath = normalizeRuntimePathForComparison(setup.path)
  const firstOfCheckout = findReadySetupTarget(
    actionable,
    reposById,
    (entry) =>
      entry.projectId === setup.projectId &&
      entry.hostId === setup.hostId &&
      normalizeRuntimePathForComparison(entry.path) === checkoutPath
  )
  return readyOr(firstOfCheckout ?? createTarget(setup, reposById), 'setup-not-found')
}

function resolveProjectOnHost(
  projectId: string,
  hostId: ExecutionHostId,
  { actionable, reposById }: SetupCandidates
): WorkspaceCreationTargetResolution {
  const isOnHost = (setup: ProjectHostSetup): boolean =>
    setup.projectId === projectId && setup.hostId === hostId
  const firstSetup = actionable.find(isOnHost)
  if (firstSetup && !isReadySetup(firstSetup)) {
    return unavailable('setup-not-ready')
  }
  return readyOr(
    findReadySetupTarget(actionable, reposById, isOnHost),
    'project-not-set-up-on-host'
  )
}

/** No host was named: the preferred, focused and active hosts come first, then any ready one. */
function resolveProjectOnLikeliestHost(
  projectId: string,
  { preferredHostId, focusedHostScope, activeHostId }: ProjectHostWorkspaceTargetInput,
  { actionable, reposById }: SetupCandidates
): WorkspaceCreationTargetResolution {
  const focusedHostId = focusedHostScope === ALL_EXECUTION_HOSTS_SCOPE ? null : focusedHostScope
  for (const likelyHostId of [preferredHostId, focusedHostId, activeHostId]) {
    const target =
      likelyHostId &&
      findReadySetupTarget(
        actionable,
        reposById,
        (setup) => setup.projectId === projectId && sameExecutionHostId(setup.hostId, likelyHostId)
      )
    if (target) {
      return { status: 'ready', target }
    }
  }
  return readyOr(
    findReadySetupTarget(actionable, reposById, (setup) => setup.projectId === projectId),
    'project-has-no-ready-setup'
  )
}

/** The most exact choice made decides: a setup, then a project with or without its host, then a host alone. */
export function resolveWorkspaceCreationTarget(
  input: ProjectHostWorkspaceTargetInput
): WorkspaceCreationTargetResolution {
  const { actionableHostIds, eligibleRepos, hostId, projectHostSetupId, projectId } = input
  if (eligibleRepos.length === 0) {
    return unavailable('no-eligible-repo')
  }

  const model = getProjectSetupModel(input)
  const all = model?.setups ?? []
  const actionable = actionableHostIds
    ? all.filter((setup) => actionableHostIds.has(setup.hostId))
    : all
  const reposById = groupReposById(eligibleRepos)
  const candidates: SetupCandidates = { all, actionable, reposById }

  if (projectHostSetupId) {
    return resolveChosenSetup(projectHostSetupId, input, candidates)
  }
  if (projectId) {
    if (!model?.projects.some((project) => project.id === projectId)) {
      return unavailable('project-not-found')
    }
    return hostId
      ? resolveProjectOnHost(projectId, hostId, candidates)
      : resolveProjectOnLikeliestHost(projectId, input, candidates)
  }
  if (hostId) {
    // Explicit host selection must never fall through to another ready host or legacy repo.
    return readyOr(
      findReadySetupTarget(actionable, reposById, (setup) => setup.hostId === hostId),
      'project-not-set-up-on-host'
    )
  }

  return resolveLegacyWorkspaceCreationTarget({
    eligibleRepos,
    reposById,
    allSetups: all,
    setups: actionable,
    draftRepoId: input.draftRepoId,
    initialRepoId: input.initialRepoId,
    activeRepoId: input.activeRepoId,
    focusedHostScope: input.focusedHostScope,
    preferredHostId: input.preferredHostId,
    activeHostId: input.activeHostId,
    actionableHostIds,
    createTarget,
    findReadySetupTarget
  })
}
