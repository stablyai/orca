import {
  ALL_EXECUTION_HOSTS_SCOPE,
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '../../../../../shared/project/catalog/hidden-projects'
import {
  getProjectIdentityKey,
  projectHostSetupProjectionFromRepos
} from '../../../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { resolveNewWorkspaceDialogRepoId } from '../../../../../shared/new-workspace/new-workspace-dialog-repo'
import type {
  WorkspaceCreationTarget,
  WorkspaceCreationTargetResolution
} from './project-host-workspace-target'

export function sameExecutionHostId(
  a: ExecutionHostId | null | undefined,
  b: ExecutionHostId | null | undefined
): boolean {
  if (!a || !b) {
    return false
  }
  return a === b || canonicalExecutionHostId(a) === canonicalExecutionHostId(b)
}

/** True when pinning projectHostSetupId won't fail closed with setup-not-found (raw setup exists, or store is in projected-only mode). */
export function canPinProjectHostSetup(
  projectHostSetups: readonly ProjectHostSetup[],
  projectHostSetupId: string | null | undefined,
  hostId: ExecutionHostId | null | undefined
): boolean {
  if (!projectHostSetupId || !hostId) {
    return false
  }
  return (
    projectHostSetups.length === 0 ||
    projectHostSetups.some(
      (setup) => setup.id === projectHostSetupId && sameExecutionHostId(setup.hostId, hostId)
    )
  )
}

type LegacyTargetRequest = {
  eligibleRepos: readonly Repo[]
  reposById: ReadonlyMap<string, readonly Repo[]>
  allSetups: readonly ProjectHostSetup[]
  setups: readonly ProjectHostSetup[]
  draftRepoId?: string | null
  initialRepoId?: string | null
  activeRepoId?: string | null
  focusedHostScope?: ExecutionHostScope | null
  preferredHostId?: ExecutionHostId | null
  activeHostId?: ExecutionHostId | null
  actionableHostIds?: ReadonlySet<ExecutionHostId>
  createTarget: (
    setup: ProjectHostSetup,
    reposById: ReadonlyMap<string, readonly Repo[]>
  ) => WorkspaceCreationTarget | null
  findReadySetupTarget: (
    setups: readonly ProjectHostSetup[],
    reposById: ReadonlyMap<string, readonly Repo[]>,
    predicate: (setup: ProjectHostSetup) => boolean
  ) => WorkspaceCreationTarget | null
}

export function resolveLegacyWorkspaceCreationTarget(
  request: LegacyTargetRequest
): WorkspaceCreationTargetResolution {
  const { activeHostId, draftRepoId, focusedHostScope, preferredHostId, reposById } = request
  const focusedHostId =
    focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE ? focusedHostScope : null
  const hostsByPriority = [preferredHostId, focusedHostId, activeHostId].filter(
    (candidate): candidate is ExecutionHostId => Boolean(candidate)
  )
  if (!hasSeededRepo(request)) {
    // Return the first listed ready target so a broken sibling doesn't hijack selection.
    const target = findListedRepoTarget(request, hostsByPriority)
    if (target) {
      return { status: 'ready', target }
    }
  }

  const repoId = resolveNewWorkspaceDialogRepoId({
    eligibleRepos: request.eligibleRepos,
    draftRepoId,
    initialRepoId: request.initialRepoId,
    activeRepoId: request.activeRepoId,
    focusedHostScope: ALL_EXECUTION_HOSTS_SCOPE
  })
  const copies = findRepoCopies(request, repoId, focusedHostId)
  // Retarget an implicitly seeded repo to the user's preferred host when that project has a listed setup there.
  if (preferredHostId && !draftRepoId && copies.all.length > 0) {
    const target = findSameProjectTargetOnHost(request, copies, preferredHostId)
    if (target) {
      return { status: 'ready', target }
    }
  }

  const allowHidden = Boolean(
    repoId && (repoId === draftRepoId || repoId === request.initialRepoId)
  )
  const orderedCopies = orderRepoCopies(copies, allowHidden)
  const repoTarget =
    firstTarget(orderedCopies, (copy) => resolveRepoCopyTarget(request, copy)) ??
    (repoId
      ? findRepoSetupTarget(
          request,
          repoId,
          preferredHostId ?? focusedHostId ?? activeHostId,
          allowHidden
        )
      : null)
  if (repoTarget) {
    return { status: 'ready', target: repoTarget }
  }
  if (draftRepoId && reposById.has(draftRepoId)) {
    // An explicit repo must not fall back to a different ready project/host.
    return { status: 'unavailable', reason: 'setup-not-found' }
  }

  const fallbackTarget = findAnyReadyTarget(request, hostsByPriority)
  return fallbackTarget
    ? { status: 'ready', target: fallbackTarget }
    : {
        status: 'unavailable',
        reason: orderedCopies.length > 0 ? 'setup-not-found' : 'no-eligible-repo'
      }
}

function firstTarget<T>(
  candidates: readonly T[],
  resolve: (candidate: T) => WorkspaceCreationTarget | null
): WorkspaceCreationTarget | null {
  for (const candidate of candidates) {
    const target = resolve(candidate)
    if (target) {
      return target
    }
  }
  return null
}

function hasSeededRepo(request: LegacyTargetRequest): boolean {
  const { activeRepoId, draftRepoId, initialRepoId, reposById } = request
  return (
    (draftRepoId != null && reposById.has(draftRepoId)) ||
    (initialRepoId != null && reposById.has(initialRepoId)) ||
    (activeRepoId != null &&
      (reposById.get(activeRepoId) ?? []).some((repo) => !isRepoHiddenFromProjects(repo)))
  )
}

function findListedRepoTarget(
  request: LegacyTargetRequest,
  hostIds: readonly ExecutionHostId[]
): WorkspaceCreationTarget | null {
  return firstTarget(hostIds, (hostId) =>
    firstTarget(request.eligibleRepos, (repo) =>
      isRepoHiddenFromProjects(repo) || !sameExecutionHostId(getRepoExecutionHostId(repo), hostId)
        ? null
        : resolveRepoCopyTarget(request, repo)
    )
  )
}

/** The target for one host's copy of a repo, from its stored setup or, without one, a projected setup. */
function resolveRepoCopyTarget(
  { actionableHostIds, allSetups, createTarget, reposById }: LegacyTargetRequest,
  copy: Repo
): WorkspaceCreationTarget | null {
  const isActionable = (hostId: ExecutionHostId): boolean =>
    !actionableHostIds || actionableHostIds.has(hostId)
  const copyHostId = getRepoExecutionHostId(copy)
  const storedSetups = allSetups.filter(
    (setup) => setup.repoId === copy.id && sameExecutionHostId(setup.hostId, copyHostId)
  )
  if (storedSetups.length > 0) {
    // Never fabricate a ready projected setup over an existing non-ready or unactionable stored setup.
    const readySetup = storedSetups.find(
      (setup) => setup.setupState === 'ready' && isActionable(setup.hostId)
    )
    return readySetup ? createTarget(readySetup, reposById) : null
  }
  const projectedSetup = projectHostSetupProjectionFromRepos([copy]).setups[0]
  return isActionable(projectedSetup.hostId) ? createTarget(projectedSetup, reposById) : null
}

/** Every host's copy of one repo, and which of them the preferred, focused and active hosts hold. */
type RepoCopies = {
  all: readonly Repo[]
  preferred: Repo | null
  focused: Repo | null
  active: Repo | null
}

function findRepoCopies(
  { activeHostId, preferredHostId, reposById }: LegacyTargetRequest,
  repoId: string | null,
  focusedHostId: ExecutionHostId | null
): RepoCopies {
  const all = repoId ? (reposById.get(repoId) ?? []) : []
  const onHost = (hostId: ExecutionHostId | null | undefined): Repo | null =>
    all.find((copy) => sameExecutionHostId(getRepoExecutionHostId(copy), hostId)) ?? null
  return {
    all,
    preferred: onHost(preferredHostId),
    focused: onHost(focusedHostId),
    active: onHost(activeHostId)
  }
}

function findSameProjectTargetOnHost(
  request: LegacyTargetRequest,
  copies: RepoCopies,
  hostId: ExecutionHostId
): WorkspaceCreationTarget | null {
  const seedRepo = copies.preferred ?? copies.active ?? copies.focused ?? copies.all[0]
  const seedHostId = getRepoExecutionHostId(seedRepo)
  const seedSetup = request.allSetups.find(
    (setup) => setup.repoId === seedRepo.id && sameExecutionHostId(setup.hostId, seedHostId)
  )
  const projectId = seedSetup?.projectId ?? getProjectIdentityKey(seedRepo)
  return request.findReadySetupTarget(
    request.setups,
    request.reposById,
    (setup) =>
      setup.projectId === projectId &&
      sameExecutionHostId(setup.hostId, hostId) &&
      isListedSetup(request, setup)
  )
}

/** Preferred, focused, then active copy, so an unreachable default host never shadows a reachable sibling copy. */
function orderRepoCopies(copies: RepoCopies, allowHidden: boolean): Repo[] {
  const candidates = [copies.preferred, copies.focused, copies.active]
  if (copies.all.length === 1) {
    candidates.push(copies.all[0])
  }
  const usable = candidates.filter(
    (copy): copy is Repo => copy !== null && (allowHidden || !isRepoHiddenFromProjects(copy))
  )
  return [...new Set(usable)]
}

function isListedSetup(
  { createTarget, reposById }: LegacyTargetRequest,
  setup: ProjectHostSetup
): boolean {
  const target = createTarget(setup, reposById)
  return Boolean(target && !isRepoHiddenFromProjects(target.repo))
}

function findRepoSetupTarget(
  request: LegacyTargetRequest,
  repoId: string,
  hostId: ExecutionHostId | null | undefined,
  allowHidden: boolean
): WorkspaceCreationTarget | null {
  const { findReadySetupTarget, reposById, setups } = request
  const belongsToRepo = (setup: ProjectHostSetup): boolean =>
    setup.repoId === repoId && (allowHidden || isListedSetup(request, setup))
  return (
    (hostId
      ? findReadySetupTarget(
          setups,
          reposById,
          (setup) => sameExecutionHostId(setup.hostId, hostId) && belongsToRepo(setup)
        )
      : null) ?? findReadySetupTarget(setups, reposById, belongsToRepo)
  )
}

function findAnyReadyTarget(
  request: LegacyTargetRequest,
  hostIds: readonly ExecutionHostId[]
): WorkspaceCreationTarget | null {
  const { findReadySetupTarget, reposById, setups } = request
  return (
    firstTarget(hostIds, (hostId) =>
      findReadySetupTarget(
        setups,
        reposById,
        (setup) => sameExecutionHostId(setup.hostId, hostId) && isListedSetup(request, setup)
      )
    ) ??
    findReadySetupTarget(setups, reposById, (setup) => isListedSetup(request, setup)) ??
    findReadySetupTarget(setups, reposById, () => true)
  )
}
