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

export function resolveLegacyWorkspaceCreationTarget(args: {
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
}): WorkspaceCreationTargetResolution {
  const {
    actionableHostIds,
    activeHostId,
    allSetups,
    createTarget,
    draftRepoId,
    eligibleRepos,
    findReadySetupTarget,
    focusedHostScope,
    preferredHostId,
    reposById,
    setups
  } = args

  const effectiveFocusedHostScope: ExecutionHostScope =
    focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE
      ? focusedHostScope
      : (preferredHostId ?? activeHostId ?? ALL_EXECUTION_HOSTS_SCOPE)
  const repoId = resolveNewWorkspaceDialogRepoId({
    eligibleRepos,
    draftRepoId,
    initialRepoId: args.initialRepoId,
    activeRepoId: args.activeRepoId,
    focusedHostScope: effectiveFocusedHostScope
  })
  const legacyCandidates = repoId ? (reposById.get(repoId) ?? []) : []
  const focusedLegacyRepo =
    focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE
      ? legacyCandidates.find((candidate) =>
          sameExecutionHostId(getRepoExecutionHostId(candidate), focusedHostScope)
        )
      : null
  const activeLegacyRepo = activeHostId
    ? legacyCandidates.find((candidate) =>
        sameExecutionHostId(getRepoExecutionHostId(candidate), activeHostId)
      )
    : null
  const preferredLegacyRepo = preferredHostId
    ? legacyCandidates.find((candidate) =>
        sameExecutionHostId(getRepoExecutionHostId(candidate), preferredHostId)
      )
    : null

  const isListedSetup = (setup: ProjectHostSetup): boolean => {
    const target = createTarget(setup, reposById)
    return Boolean(target && !isRepoHiddenFromProjects(target.repo))
  }

  // Retarget an implicitly seeded repo to the user's preferred host when that project has a listed setup there.
  if (preferredHostId && !draftRepoId && legacyCandidates.length > 0) {
    const seedRepo =
      preferredLegacyRepo ?? activeLegacyRepo ?? focusedLegacyRepo ?? legacyCandidates[0]
    const seedHostId = getRepoExecutionHostId(seedRepo)
    const seedSetup = allSetups.find(
      (setup) => setup.repoId === seedRepo.id && sameExecutionHostId(setup.hostId, seedHostId)
    )
    const seedProjectId = seedSetup?.projectId ?? getProjectIdentityKey(seedRepo)
    const preferredTarget = findReadySetupTarget(
      setups,
      reposById,
      (setup) =>
        setup.projectId === seedProjectId &&
        sameExecutionHostId(setup.hostId, preferredHostId) &&
        isListedSetup(setup)
    )
    if (preferredTarget) {
      return { status: 'ready', target: preferredTarget }
    }
  }

  const resolveCandidateRepoTarget = (candidate: Repo): WorkspaceCreationTarget | null => {
    const projectedLegacySetup = projectHostSetupProjectionFromRepos([candidate]).setups[0]
    const candidateHostId = getRepoExecutionHostId(candidate)
    const candidateSetup =
      setups.find(
        (setup) =>
          setup.repoId === candidate.id &&
          sameExecutionHostId(setup.hostId, candidateHostId) &&
          setup.setupState === 'ready'
      ) ??
      (!actionableHostIds || actionableHostIds.has(projectedLegacySetup.hostId)
        ? projectedLegacySetup
        : null)
    return candidateSetup ? createTarget(candidateSetup, reposById) : null
  }

  // Try preferred, focused, and active copies in order so an unreachable default host never shadows a reachable sibling copy.
  const orderedLegacyCandidates: Repo[] = []
  for (const candidate of [preferredLegacyRepo, focusedLegacyRepo, activeLegacyRepo]) {
    if (candidate && !orderedLegacyCandidates.includes(candidate)) {
      orderedLegacyCandidates.push(candidate)
    }
  }
  if (legacyCandidates.length === 1 && !orderedLegacyCandidates.includes(legacyCandidates[0])) {
    orderedLegacyCandidates.push(legacyCandidates[0])
  }
  let legacyTarget: WorkspaceCreationTarget | null = null
  for (const candidate of orderedLegacyCandidates) {
    legacyTarget = resolveCandidateRepoTarget(candidate)
    if (legacyTarget) {
      break
    }
  }
  if (!legacyTarget && repoId) {
    const focusedHostId =
      focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE ? focusedHostScope : null
    const disambiguatedHostId = preferredHostId ?? focusedHostId ?? activeHostId
    legacyTarget =
      (disambiguatedHostId
        ? findReadySetupTarget(
            setups,
            reposById,
            (setup) =>
              setup.repoId === repoId && sameExecutionHostId(setup.hostId, disambiguatedHostId)
          )
        : null) ?? findReadySetupTarget(setups, reposById, (setup) => setup.repoId === repoId)
  }
  if (legacyTarget) {
    return { status: 'ready', target: legacyTarget }
  }
  if (draftRepoId && reposById.has(draftRepoId)) {
    // An explicit repo must not fall back to a different ready project/host.
    return { status: 'unavailable', reason: 'setup-not-found' }
  }
  const fallbackTarget =
    (preferredHostId
      ? findReadySetupTarget(
          setups,
          reposById,
          (setup) => sameExecutionHostId(setup.hostId, preferredHostId) && isListedSetup(setup)
        )
      : null) ??
    findReadySetupTarget(setups, reposById, isListedSetup) ??
    findReadySetupTarget(setups, reposById, () => true)
  return fallbackTarget
    ? { status: 'ready', target: fallbackTarget }
    : {
        status: 'unavailable',
        reason: orderedLegacyCandidates.length > 0 ? 'setup-not-found' : 'no-eligible-repo'
      }
}
