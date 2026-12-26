import type { Repo } from '../../../shared/repository/repo-types'
import { isRepoHidden } from '../../../shared/project/catalog/hidden-projects'
import type { Store } from '../../persistence/loading-store/store'

/** Adding a hidden project by hand lists it again. Null when it was not hidden. */
export function relistHiddenProject(store: Pick<Store, 'updateRepo'>, repo: Repo): Repo | null {
  return isRepoHidden(repo) ? store.updateRepo(repo, { hiddenAt: null }) : null
}
