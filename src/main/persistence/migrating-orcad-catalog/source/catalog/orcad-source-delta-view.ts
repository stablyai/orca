// Export only additions from older builds by subtracting prior migrations from a profile copy.
import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationDormantStatePayload,
  OrcadMigrationManifest,
  OrcadMigrationManifestSource
} from '../../../../../shared/orcad-migration/orcad-migration-manifest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import { subtractOrcadSourceCatalogState } from './orcad-source-catalog-subtraction'
import {
  collectOrcadMigrationUntransferredDependencyCensus,
  type OrcadMigrationSourceDependencyCensus
} from '../sessions/orcad-source-dependency-census'
import { subtractOrcadMigrationSourceDormantState } from '../dormancy/orcad-source-dormant-subtraction'
import { collectOrcadMigrationSourceDormantState } from '../dormancy/orcad-source-dormant-state'
import { subtractOrcadMigrationScopeWorkspaceSession } from '../sessions/orcad-source-workspace-session-subtraction'

export type OrcadMigrationDeltaView = {
  getRepos: () => Repo[]
  getFolderWorkspaces: () => FolderWorkspace[]
  getProjectGroups: () => ProjectGroup[]
  parts: {
    orcadSourceExport: {
      collectOrcadMigrationSourceDormantState: (
        source: OrcadMigrationManifestSource,
        catalog: OrcadMigrationCatalogPayload,
        destinationEnvironmentId?: string
      ) => OrcadMigrationDormantStatePayload
      inspectOrcadMigrationUntransferredDependencies: (
        manifest: OrcadMigrationManifest
      ) => OrcadMigrationSourceDependencyCensus
    }
  }
}

/** moved includes today's edits to previously migrated rows. */
export function createOrcadMigrationDeltaView(
  runtime: Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage'>,
  moved: OrcadMigrationManifest
): OrcadMigrationDeltaView {
  const state = structuredClone(runtime.state)
  subtractOrcadSourceCatalogState(state, moved)
  subtractOrcadMigrationSourceDormantState(state, moved)
  // The server owns the moved projects' tabs now, even ones the older build left unmovable.
  subtractOrcadMigrationScopeWorkspaceSession(state, moved)
  const storage = runtime.terminalScrollbackSnapshotStorage
  return {
    getRepos: () => state.repos,
    getFolderWorkspaces: () => state.folderWorkspaces,
    getProjectGroups: () => state.projectGroups,
    parts: {
      orcadSourceExport: {
        collectOrcadMigrationSourceDormantState: (source, catalog, destinationEnvironmentId) =>
          collectOrcadMigrationSourceDormantState(
            state,
            source,
            catalog,
            storage,
            destinationEnvironmentId
          ).payload,
        inspectOrcadMigrationUntransferredDependencies: (manifest) =>
          collectOrcadMigrationUntransferredDependencyCensus(state, manifest, storage)
      }
    }
  }
}
