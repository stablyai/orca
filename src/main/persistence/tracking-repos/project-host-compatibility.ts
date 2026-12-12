import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { projectHostSetupProjectionFromRepos } from '../../../shared/project/host-setup/project-host-setup-projection'
import {
  carryProjectStateThroughIdentityChange,
  followProjectIdentitySuccession,
  type ProjectIdBindings
} from '../../../shared/project/catalog/project-identity-succession'
import { markWorktreeRouteInputsChanged } from '../../workspaces/catalog/local-worktree-scan-generation'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'

type ProjectCatalogState = Pick<PersistedState, 'projects' | 'projectHostSetups'>

type ProjectHostSetupCompatibilityMerge = {
  state: ProjectCatalogState & ProjectIdBindings
  remappedProjectIds: ReadonlyMap<string, string>
}

/** True when the merge changed neither the catalog nor any Project ID binding. */
export function projectHostSetupCompatibilityStateEqual(
  state: ProjectCatalogState,
  merged: ProjectCatalogState & ProjectIdBindings
): boolean {
  const { projects, projectHostSetups, ...movedBindings } = merged
  return (
    Object.keys(movedBindings).length === 0 &&
    arraysEqualByJson(state.projects ?? [], projects ?? []) &&
    arraysEqualByJson(state.projectHostSetups ?? [], projectHostSetups ?? [])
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
  state: ProjectCatalogState & ProjectIdBindings,
  repos: readonly Repo[]
): ProjectHostSetupCompatibilityMerge {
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
  const projects = [...succession.projects, ...independentProjects]
  const followed = followProjectIdentitySuccession(state, succession, projects)
  return {
    state: {
      projects,
      projectHostSetups: [...projection.setups, ...independentSetups],
      ...followed.bindings
    },
    remappedProjectIds: followed.remappedProjectIds
  }
}

/** Host secret bindings live outside profile state, so they follow a Project ID succession here. */
function moveProjectSecretBindings(remappedProjectIds: ReadonlyMap<string, string>): void {
  if (remappedProjectIds.size === 0) {
    return
  }
  getHostProjectSecretBindingStore()
    .followRenamedProjects(remappedProjectIds)
    .catch((error: unknown) => {
      console.warn('[projects] Failed to move secret bindings to a renamed Project:', error)
    })
}

/** Merge for a profile load; also moves host secret bindings to renamed Projects. */
export function mergeLoadedProjectHostSetupState(
  state: ProjectCatalogState & ProjectIdBindings,
  repos: readonly Repo[]
): ProjectCatalogState & ProjectIdBindings {
  const merged = mergeProjectHostSetupCompatibilityState(state, repos)
  moveProjectSecretBindings(merged.remappedProjectIds)
  return merged.state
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

/** Project membership decides each repo's Git runtime, so applying it changes catalog routes.
 *  Returns the binding domains a Project ID succession rewrote. */
export function applyProjectHostSetupCompatibilityState(
  state: ProjectCatalogState & ProjectIdBindings,
  repos: readonly Repo[]
): string[] {
  const previousProjectIds = new Set((state.projects ?? []).map((project) => project.id))
  const merged = mergeProjectHostSetupCompatibilityState(state, repos)
  const { projects, projectHostSetups, ...bindings } = merged.state
  Object.assign(state, { projects, projectHostSetups }, bindings)
  markWorktreeRouteInputsChanged()
  // Why: load already moved secrets older builds stranded; only Projects renamed now touch the file.
  const renamedNow = [...merged.remappedProjectIds].filter(([id]) => previousProjectIds.has(id))
  moveProjectSecretBindings(new Map(renamedNow))
  return Object.keys(bindings)
}
