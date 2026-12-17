import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getRepoExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  isProjectIdentityEndpointAlias,
  projectHostSetupProjectionFromRepos
} from '../../../../../shared/project/host-setup/project-host-setup-projection'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { findSoleHostCopy } from '../../../../../shared/worktree/host-qualified-identity'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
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

export function resolveWorkspaceCreationTarget(
  input: ProjectHostWorkspaceTargetInput
): WorkspaceCreationTargetResolution {
  const {
    activeHostId,
    eligibleRepos,
    focusedHostScope,
    hostId,
    preferredHostId,
    projectHostSetupId,
    projectId
  } = input
  if (eligibleRepos.length === 0) {
    return { status: 'unavailable', reason: 'no-eligible-repo' }
  }

  const model = getProjectSetupModel(input)
  const reposById = new Map<string, Repo[]>()
  for (const repo of eligibleRepos) {
    const candidates = reposById.get(repo.id) ?? []
    candidates.push(repo)
    reposById.set(repo.id, candidates)
  }
  const actionableHostIds = input.actionableHostIds
  const allSetups = model?.setups ?? []
  const setups = actionableHostIds
    ? allSetups.filter((setup) => actionableHostIds.has(setup.hostId))
    : allSetups
  const exactProjectSetupExists = Boolean(
    projectId && setups.some((setup) => setup.projectId === projectId)
  )
  const aliasProjectIds = new Set<string>()
  if (projectId && !exactProjectSetupExists) {
    for (const setup of setups) {
      const repo = (reposById.get(setup.repoId) ?? []).find(
        (candidate) => getRepoExecutionHostId(candidate) === setup.hostId
      )
      if (repo && isProjectIdentityEndpointAlias(projectId, repo)) {
        aliasProjectIds.add(setup.projectId)
      }
    }
  }
  const effectiveProjectId = aliasProjectIds.size === 1 ? [...aliasProjectIds][0] : projectId

  if (projectHostSetupId) {
    const matchingSetups = allSetups.filter((entry) => entry.id === projectHostSetupId)
    const setupHostId = input.projectHostSetupHostId ?? (matchingSetups.length > 1 ? hostId : null)
    // Unnamed: only actionable copies compete, so a lone runnable host still resolves.
    const setup = findSoleHostCopy(
      setupHostId
        ? matchingSetups.filter((entry) => entry.hostId === setupHostId)
        : matchingSetups.filter(
            (entry) => !actionableHostIds || actionableHostIds.has(entry.hostId)
          ),
      (entry) => entry.hostId
    )
    if (!setup) {
      return { status: 'unavailable', reason: 'setup-not-found' }
    }
    if (actionableHostIds && !actionableHostIds.has(setup.hostId)) {
      // Exact setup selection must fail closed; a sibling host would run files/agents somewhere the user never chose.
      return { status: 'unavailable', reason: 'setup-not-found' }
    }
    if (!isReadySetup(setup)) {
      return { status: 'unavailable', reason: 'setup-not-ready' }
    }
    // Canonicalize legacy same-checkout duplicates to the first setup; a distinct same-host checkout is its own target.
    const checkoutPath = normalizeRuntimePathForComparison(setup.path)
    const canonical =
      findReadySetupTarget(
        setups,
        reposById,
        (entry) =>
          entry.projectId === setup.projectId &&
          entry.hostId === setup.hostId &&
          normalizeRuntimePathForComparison(entry.path) === checkoutPath
      ) ?? createTarget(setup, reposById)
    if (canonical) {
      return { status: 'ready', target: canonical }
    }
    return { status: 'unavailable', reason: 'setup-not-found' }
  }

  if (
    projectId &&
    !model?.projects.some((project) => project.id === projectId) &&
    aliasProjectIds.size !== 1
  ) {
    return { status: 'unavailable', reason: 'project-not-found' }
  }

  if (effectiveProjectId && hostId) {
    const hostSetup = setups.find(
      (setup) => setup.projectId === effectiveProjectId && setup.hostId === hostId
    )
    if (hostSetup && !isReadySetup(hostSetup)) {
      return { status: 'unavailable', reason: 'setup-not-ready' }
    }
    const target = findReadySetupTarget(
      setups,
      reposById,
      (setup) => setup.projectId === effectiveProjectId && setup.hostId === hostId
    )
    if (target) {
      return { status: 'ready', target }
    }
    return { status: 'unavailable', reason: 'project-not-set-up-on-host' }
  }

  if (effectiveProjectId) {
    const focusedHostId =
      focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE ? focusedHostScope : null
    const candidateHosts = [preferredHostId, focusedHostId, activeHostId].filter(
      (candidate): candidate is ExecutionHostId => Boolean(candidate)
    )
    for (const candidateHostId of candidateHosts) {
      const hostTarget = findReadySetupTarget(
        setups,
        reposById,
        (setup) =>
          setup.projectId === effectiveProjectId &&
          sameExecutionHostId(setup.hostId, candidateHostId)
      )
      if (hostTarget) {
        return { status: 'ready', target: hostTarget }
      }
    }
    const target = findReadySetupTarget(
      setups,
      reposById,
      (setup) => setup.projectId === effectiveProjectId
    )
    if (target) {
      return { status: 'ready', target }
    }
    return { status: 'unavailable', reason: 'project-has-no-ready-setup' }
  }

  if (hostId) {
    const target = findReadySetupTarget(setups, reposById, (setup) => setup.hostId === hostId)
    if (target) {
      return { status: 'ready', target }
    }
    // Explicit host selection must never fall through to another ready host or legacy repo.
    return { status: 'unavailable', reason: 'project-not-set-up-on-host' }
  }

  return resolveLegacyWorkspaceCreationTarget({
    eligibleRepos,
    reposById,
    allSetups,
    setups,
    draftRepoId: input.draftRepoId,
    initialRepoId: input.initialRepoId,
    activeRepoId: input.activeRepoId,
    focusedHostScope,
    preferredHostId,
    activeHostId,
    actionableHostIds,
    createTarget,
    findReadySetupTarget
  })
}

export function resolveWorkspaceCreationRepoId(input: ProjectHostWorkspaceTargetInput): string {
  const resolution = resolveWorkspaceCreationTarget(input)
  return resolution.status === 'ready' ? resolution.target.repoId : ''
}
