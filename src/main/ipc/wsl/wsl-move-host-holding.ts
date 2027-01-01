/** What a distro's host holds, from its own repository and folder lists, for the move planner. */
import type { OrcadServerFolderCatalog } from '../../managed-server/migration/linking/orcad-server-folder-workspaces'
import type { OrcadServerRepository } from '../../managed-server/migration/linking/orcad-server-repositories'
import type { WslMoveHostHolding } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-delta-plan'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'

export function wslMoveHostHolding(
  repositories: readonly OrcadServerRepository[],
  { folderWorkspaces, projectGroups }: OrcadServerFolderCatalog
): WslMoveHostHolding {
  return {
    repoIds: repositories.map((repo) => repo.id),
    folderWorkspaceIds: folderWorkspaces.map((folder) => folder.id),
    projectGroupIds: projectGroups.filter(isRepoOnCatalogHost).map((group) => group.id),
    // The host keeps no per-distro generation it can report yet.
    highestGeneration: 0,
    // As the host's commit checks them: rows on other hosts are different checkouts.
    repos: repositories.filter(isRepoOnCatalogHost).map(({ id, path }) => ({ id, path }))
  }
}
