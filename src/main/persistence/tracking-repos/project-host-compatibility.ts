import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { projectHostSetupProjectionFromRepos } from '../../../shared/project/host-setup/project-host-setup-projection'
import {
  carryProjectStateThroughIdentityChange,
  remapProjectIdentityReferences,
  type ProjectIdentityReferenceState,
  type ProjectIdentityReferenceUpdates
} from '../../../shared/project/catalog/project-identity-succession'
import { markWorktreeRouteInputsChanged } from '../../workspaces/catalog/local-worktree-scan-generation'

type ProjectHostSetupCompatibilityState = Pick<PersistedState, 'projects' | 'projectHostSetups'> &
  ProjectIdentityReferenceState

type ProjectHostSetupCompatibilityResult = Pick<PersistedState, 'projects' | 'projectHostSetups'> &
  ProjectIdentityReferenceUpdates

function referenceStateEqual<K extends keyof ProjectIdentityReferenceState>(
  state: ProjectIdentityReferenceState,
  nextState: ProjectIdentityReferenceUpdates,
  field: K
): boolean {
  return (
    !Object.hasOwn(nextState, field) ||
    JSON.stringify(state[field]) === JSON.stringify(nextState[field])
  )
}

export function projectHostSetupCompatibilityStateEqual(
  state: ProjectHostSetupCompatibilityState,
  nextState: ProjectHostSetupCompatibilityResult
): boolean {
  return (
    arraysEqualByJson(state.projects ?? [], nextState.projects ?? []) &&
    arraysEqualByJson(state.projectHostSetups ?? [], nextState.projectHostSetups ?? []) &&
    referenceStateEqual(state, nextState, 'bots') &&
    referenceStateEqual(state, nextState, 'botsNewerAgents') &&
    referenceStateEqual(state, nextState, 'botOfferDrafts') &&
    referenceStateEqual(state, nextState, 'automations') &&
    referenceStateEqual(state, nextState, 'folderWorkspaces') &&
    referenceStateEqual(state, nextState, 'worktreeMeta')
  )
}

// Shared row identities avoid whole-array serialization for mostly unchanged projections.
function arraysEqualByJson<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) {
      continue
    }
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
      return false
    }
  }
  return true
}

export function isRepoBackedProjectHostSetup(
  setup: ProjectHostSetup,
  currentRepoIds: ReadonlySet<string>
): boolean {
  const repoId = typeof setup.repoId === 'string' ? setup.repoId : ''
  return repoId.length > 0 && (currentRepoIds.has(repoId) || setup.id === repoId)
}

function projectHostKey(
  setup: Pick<ProjectHostSetup, 'projectId' | 'memberId' | 'hostId'>
): string {
  return `${setup.projectId}\u0000${setup.memberId ?? ''}\u0000${setup.hostId}`
}

export function mergeProjectHostSetupCompatibilityState(
  state: ProjectHostSetupCompatibilityState,
  repos: readonly Repo[]
): ProjectHostSetupCompatibilityResult {
  const projection = projectHostSetupProjectionFromRepos(repos)
  const succession = carryProjectStateThroughIdentityChange(
    projection.projects,
    state.projects ?? []
  )
  const currentRepoIds = new Set(repos.map((repo) => repo.id))
  const projectedProjectIds = new Set(projection.projects.map((project) => project.id))
  const projectedSetupIds = new Set(projection.setups.map((setup) => setup.id))
  const projectedHosts = new Set(projection.setups.map(projectHostKey))
  // Repo-backed setups derive from repos; retain only independent rows so deletions leave no ghosts.
  const independentSetups = (state.projectHostSetups ?? [])
    .filter((setup) => {
      if (projectedSetupIds.has(setup.id)) {
        return false
      }
      return !isRepoBackedProjectHostSetup(setup, currentRepoIds)
    })
    // Follow derived project-ID succession so renamed rows cannot leave ghost projects.
    .map((setup) => {
      const remappedProjectId = succession.remappedProjectIds.get(setup.projectId)
      return remappedProjectId ? { ...setup, projectId: remappedProjectId } : setup
    })
    // After remap, drop placeholders shadowed by ready projections for the same project/member/host.
    .filter((setup) => !projectedHosts.has(projectHostKey(setup)))
  const independentProjectIds = new Set(independentSetups.map((setup) => setup.projectId))
  const independentProjects = (state.projects ?? [])
    .filter(
      (project) =>
        (project.isStandalone === true || independentProjectIds.has(project.id)) &&
        !projectedProjectIds.has(project.id)
    )
    .map((project) => ({
      ...project,
      sourceRepoIds: project.sourceRepoIds.filter((repoId) => currentRepoIds.has(repoId))
    }))
  const identityReferenceUpdates: ProjectIdentityReferenceUpdates = remapProjectIdentityReferences(
    state,
    succession.remappedProjectIds
  )
  return {
    projects: [...succession.projects, ...independentProjects],
    projectHostSetups: [...projection.setups, ...independentSetups],
    ...identityReferenceUpdates
  }
}

export function makeProjectHostSetupId(
  projectId: string,
  hostId: ExecutionHostId,
  existingIds: ReadonlySet<string>,
  requestedId?: string
): string {
  const baseId = requestedId?.trim() || `${projectId}::${hostId}`
  if (!existingIds.has(baseId)) {
    return baseId
  }
  let suffix = 2
  let candidate = `${baseId}::${suffix}`
  while (existingIds.has(candidate)) {
    suffix++
    candidate = `${baseId}::${suffix}`
  }
  return candidate
}

/** Project membership decides each repo's Git runtime, so applying it changes catalog routes. */
export function applyProjectHostSetupCompatibilityState(
  state: ProjectHostSetupCompatibilityState,
  repos: readonly Repo[]
): string[] {
  const merged = mergeProjectHostSetupCompatibilityState(state, repos)
  state.projects = merged.projects
  state.projectHostSetups = merged.projectHostSetups
  const changedDomains: string[] = []
  if ('bots' in merged) {
    state.bots = merged.bots
    changedDomains.push('bots')
  }
  if ('botsNewerAgents' in merged) {
    state.botsNewerAgents = merged.botsNewerAgents
    changedDomains.push('botsNewerAgents')
  }
  if ('botOfferDrafts' in merged) {
    state.botOfferDrafts = merged.botOfferDrafts
    changedDomains.push('botOfferDrafts')
  }
  if ('automations' in merged) {
    state.automations = merged.automations
    changedDomains.push('automations')
  }
  if ('folderWorkspaces' in merged) {
    state.folderWorkspaces = merged.folderWorkspaces
    changedDomains.push('folderWorkspaces')
  }
  if ('worktreeMeta' in merged) {
    state.worktreeMeta = merged.worktreeMeta
    changedDomains.push('worktreeMeta')
  }
  markWorktreeRouteInputsChanged()
  return changedDomains
}
