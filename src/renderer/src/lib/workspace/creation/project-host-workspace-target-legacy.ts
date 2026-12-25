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

  const resolveCandidateRepoTarget = (candidate: Repo): WorkspaceCreationTarget | null => {
    const candidateHostId = getRepoExecutionHostId(candidate)
    const matchingStoredSetups = allSetups.filter(
      (setup) => setup.repoId === candidate.id && sameExecutionHostId(setup.hostId, candidateHostId)
    )
    if (matchingStoredSetups.length > 0) {
      // Never fabricate a ready projected setup over an existing non-ready or unactionable stored setup.
      const readyStored = matchingStoredSetups.find(
        (setup) =>
          setup.setupState === 'ready' &&
          (!actionableHostIds || actionableHostIds.has(setup.hostId))
      )
      return readyStored ? createTarget(readyStored, reposById) : null
    }
    const projectedLegacySetup = projectHostSetupProjectionFromRepos([candidate]).setups[0]
    return !actionableHostIds || actionableHostIds.has(projectedLegacySetup.hostId)
      ? createTarget(projectedLegacySetup, reposById)
      : null
  }

  const focusedHostId =
    focusedHostScope && focusedHostScope !== ALL_EXECUTION_HOSTS_SCOPE ? focusedHostScope : null
  const hostPriorityOrder = [preferredHostId, focusedHostId, activeHostId].filter(
    (candidate): candidate is ExecutionHostId => Boolean(candidate)
  )
  // For unseeded opens, return the first listed ready target in host priority order directly so a broken sibling doesn't hijack selection.
  const hasSeededRepo =
    (draftRepoId != null && reposById.has(draftRepoId)) ||
    (args.initialRepoId != null && reposById.has(args.initialRepoId)) ||
    (args.activeRepoId != null &&
      (reposById.get(args.activeRepoId) ?? []).some((repo) => !isRepoHiddenFromProjects(repo)))
  if (!hasSeededRepo) {
    for (const hostId of hostPriorityOrder) {
      for (const repo of eligibleRepos) {
        if (
          isRepoHiddenFromProjects(repo) ||
          !sameExecutionHostId(getRepoExecutionHostId(repo), hostId)
        ) {
          continue
        }
        const target = resolveCandidateRepoTarget(repo)
        if (target) {
          return { status: 'ready', target }
        }
      }
    }
  }
  const repoId = resolveNewWorkspaceDialogRepoId({
    eligibleRepos,
    draftRepoId,
    initialRepoId: args.initialRepoId,
    activeRepoId: args.activeRepoId,
    focusedHostScope: ALL_EXECUTION_HOSTS_SCOPE
  })
  const legacyCandidates = repoId ? (reposById.get(repoId) ?? []) : []
  const focusedLegacyRepo = focusedHostId
    ? legacyCandidates.find((candidate) =>
        sameExecutionHostId(getRepoExecutionHostId(candidate), focusedHostId)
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

  const allowHiddenCandidate = Boolean(
    repoId && (repoId === draftRepoId || repoId === args.initialRepoId)
  )
  // Try preferred, focused, and active copies in order so an unreachable default host never shadows a reachable sibling copy.
  const orderedLegacyCandidates: Repo[] = []
  for (const candidate of [preferredLegacyRepo, focusedLegacyRepo, activeLegacyRepo]) {
    if (
      candidate &&
      (allowHiddenCandidate || !isRepoHiddenFromProjects(candidate)) &&
      !orderedLegacyCandidates.includes(candidate)
    ) {
      orderedLegacyCandidates.push(candidate)
    }
  }
  if (
    legacyCandidates.length === 1 &&
    (allowHiddenCandidate || !isRepoHiddenFromProjects(legacyCandidates[0])) &&
    !orderedLegacyCandidates.includes(legacyCandidates[0])
  ) {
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
    const disambiguatedHostId = preferredHostId ?? focusedHostId ?? activeHostId
    const matchesVisibility = (setup: ProjectHostSetup): boolean =>
      allowHiddenCandidate || isListedSetup(setup)
    legacyTarget =
      (disambiguatedHostId
        ? findReadySetupTarget(
            setups,
            reposById,
            (setup) =>
              setup.repoId === repoId &&
              sameExecutionHostId(setup.hostId, disambiguatedHostId) &&
              matchesVisibility(setup)
          )
        : null) ??
      findReadySetupTarget(
        setups,
        reposById,
        (setup) => setup.repoId === repoId && matchesVisibility(setup)
      )
  }
  if (legacyTarget) {
    return { status: 'ready', target: legacyTarget }
  }
  if (draftRepoId && reposById.has(draftRepoId)) {
    // An explicit repo must not fall back to a different ready project/host.
    return { status: 'unavailable', reason: 'setup-not-found' }
  }
  let fallbackTarget: WorkspaceCreationTarget | null = null
  for (const host of hostPriorityOrder) {
    fallbackTarget = findReadySetupTarget(
      setups,
      reposById,
      (setup) => sameExecutionHostId(setup.hostId, host) && isListedSetup(setup)
    )
    if (fallbackTarget) {
      break
    }
  }
  fallbackTarget =
    fallbackTarget ??
    findReadySetupTarget(setups, reposById, isListedSetup) ??
    findReadySetupTarget(setups, reposById, () => true)
  return fallbackTarget
    ? { status: 'ready', target: fallbackTarget }
    : {
        status: 'unavailable',
        reason: orderedLegacyCandidates.length > 0 ? 'setup-not-found' : 'no-eligible-repo'
      }
}
