import type { AppState } from '@/store/types'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'

type WorktreeCatalogs = AppState['worktreeCatalogAuthorityByRepoHost']
type FolderCatalogs = AppState['folderWorkspaceCatalogByHost']

const idsByWorktreeCatalogs = new WeakMap<WorktreeCatalogs, ReadonlySet<string>>()
const idsByFolderCatalogs = new WeakMap<FolderCatalogs, ReadonlySet<string>>()

function worktreeCatalogRuntimeIds(catalogs: WorktreeCatalogs): ReadonlySet<string> {
  let ids = idsByWorktreeCatalogs.get(catalogs)
  if (!ids) {
    ids = new Set(
      Object.values(catalogs).flatMap((catalog) => catalog?.runtimeAuthority?.environmentId ?? [])
    )
    idsByWorktreeCatalogs.set(catalogs, ids)
  }
  return ids
}

function folderCatalogRuntimeIds(catalogs: FolderCatalogs): ReadonlySet<string> {
  let ids = idsByFolderCatalogs.get(catalogs)
  if (!ids) {
    ids = new Set(
      Object.values(catalogs).flatMap((catalog) =>
        catalog?.target.kind === 'environment' ? catalog.target.environmentId : []
      )
    )
    idsByFolderCatalogs.set(catalogs, ids)
  }
  return ids
}

/** A remote listing stops proving absence on reconnect, even while the catalog is unchanged. */
export function activityCatalogConnections(
  state: Pick<AppState, 'worktreeCatalogAuthorityByRepoHost' | 'folderWorkspaceCatalogByHost'>
): string {
  let key = ''
  for (const ids of [
    worktreeCatalogRuntimeIds(state.worktreeCatalogAuthorityByRepoHost),
    folderCatalogRuntimeIds(state.folderWorkspaceCatalogByHost)
  ]) {
    for (const id of ids) {
      key += `${getRuntimeEnvironmentConnectionGeneration(id)}:${getEnvironmentSshStateGeneration(id)},`
    }
  }
  return key
}
