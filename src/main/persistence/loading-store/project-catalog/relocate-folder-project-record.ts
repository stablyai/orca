import type { Repo } from '../../../../shared/repository/repo-types'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { REPO_CATALOG_DOMAINS } from '../../profile-save-domains'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { MetadataLineageOperations } from '../workspace-lineage/metadata-lineage-operations'
import { relocateFolderWorkspaceIdentities } from '../workspace-lineage/worktree-identity-adoption'
import {
  type RepoLifecycleOperations,
  syncProjectHostSetupCompatibilityState
} from './repo-lifecycle-operations'

export function relocateFolderProjectRecord(
  context: {
    runtime: Pick<StoreRuntimeState, 'state' | 'heldLayouts'>
    repos: RepoLifecycleOperations
    scheduling: WriteSchedulingOperations
    metadata: MetadataLineageOperations
  },
  repo: Repo,
  path: string
): { oldId: string; newId: string }[] {
  const row = context.runtime.state.repos.find(
    (entry) => entry.id === repo.id && isRepoOnCatalogHost(entry)
  )
  if (!row || row.path !== repo.path || !isFolderRepo(row)) {
    throw new Error('The registered folder project changed. Try again.')
  }
  const moves = relocateFolderWorkspaceIdentities(context, row, path)
  row.path = path
  syncProjectHostSetupCompatibilityState(context.repos)
  bumpLocalWorktreeScanGeneration(row.id)
  scheduleSave(context.scheduling, REPO_CATALOG_DOMAINS)
  return moves
}
