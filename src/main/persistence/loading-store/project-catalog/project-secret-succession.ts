import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  ProjectIdBindingDomain,
  ProjectIdBindings
} from '../../../../shared/project/catalog/project-identity-succession'
import {
  applyProjectHostSetupCompatibilityState,
  mergeProjectHostSetupCompatibilityState,
  type ProjectCatalogState
} from '../../tracking-repos/project-host-compatibility'
import { getHostProjectSecretBindingStore } from '../../../credentials/project-secrets/host-project-secret-binding-store'

// Why: host secret bindings live in their own file outside profile state, so the catalog merge cannot carry them.
function followRenamedProjectSecretBindings(remappedProjectIds: ReadonlyMap<string, string>): void {
  if (remappedProjectIds.size === 0) {
    return
  }
  getHostProjectSecretBindingStore()
    .followRenamedProjects(remappedProjectIds)
    .catch((error: unknown) => {
      console.warn('[projects] Failed to move secret bindings to a renamed Project:', error)
    })
}

/** Profile-load merge; host secrets follow every remapped ID, which repairs ones older builds stranded. */
export function mergeLoadedProjectCatalog(
  state: ProjectCatalogState & ProjectIdBindings,
  repos: readonly Repo[]
): ProjectCatalogState & ProjectIdBindings {
  const merged = mergeProjectHostSetupCompatibilityState(state, repos)
  followRenamedProjectSecretBindings(merged.remappedProjectIds)
  return merged.state
}

/** Applies the repo-derived catalog; returns the binding domains to save with it. */
export function applyRepoProjectCatalog(
  state: ProjectCatalogState & ProjectIdBindings,
  repos: readonly Repo[]
): ProjectIdBindingDomain[] {
  const applied = applyProjectHostSetupCompatibilityState(state, repos)
  followRenamedProjectSecretBindings(applied.renamedProjectIds)
  return applied.movedBindingDomains
}
