import {
  isHostLocalProjectId,
  projectHostSetupProjectionFromRepos
} from '../../../shared/project/host-setup/project-host-setup-projection'
import { strandedHostLocalProjectIds } from '../../../shared/project/catalog/project-identity-succession'
import type { Store } from '../../persistence/loading-store/store'
import { getHostProjectSecretBindingStore } from './host-project-secret-binding-store'

/** Host secret bindings live outside profile state, so they follow a renamed Project here. Only a
 * host-local `repo:<id>` predecessor moves: a portable ID's bindings are shared by every profile. */
export function moveHostLocalProjectSecrets(remappedProjectIds: ReadonlyMap<string, string>): void {
  const hostLocalRenames = new Map(
    [...remappedProjectIds].filter(([previousId]) => isHostLocalProjectId(previousId))
  )
  if (hostLocalRenames.size === 0) {
    return
  }
  getHostProjectSecretBindingStore()
    .followRenamedProjects(hostLocalRenames)
    .catch((error: unknown) => {
      console.warn('[projects] Failed to move secret bindings to a renamed Project:', error)
    })
}

/** Moves secrets older builds left on the `repo:<id>` of a since-promoted Project; live store only. */
export function moveStrandedHostLocalProjectSecrets(
  store: Pick<Store, 'getRepos' | 'getProjects'>
): void {
  const liveProjectIds = new Set(store.getProjects().map((project) => project.id))
  const projected = projectHostSetupProjectionFromRepos(store.getRepos()).projects
  moveHostLocalProjectSecrets(strandedHostLocalProjectIds(projected, liveProjectIds))
}
