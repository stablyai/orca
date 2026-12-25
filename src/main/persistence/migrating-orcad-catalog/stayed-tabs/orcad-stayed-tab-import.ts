import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type {
  OrcadStayedTabsImport,
  OrcadStayedTabsImportResult
} from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../../loading-store/profile-writing/write-scheduling'
import type { MetadataLineageOperations } from '../../loading-store/workspace-lineage/metadata-lineage-operations'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import { applyPreparedOrcadMigrationWorkspaceSession } from '../destination/orcad-destination-workspace-session'
import { withStayedTabs } from './orcad-stayed-tabs-merge'

/** The workspace's own metadata row is the receipt, so it is one id long and goes with the workspace. */
export class OrcadStayedTabImportPersistence {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'state'>,
    private readonly metadata: Pick<
      MetadataLineageOperations,
      'getWorktreeMetaForHost' | 'setWorktreeMeta'
    >,
    private readonly scheduling: Pick<WriteSchedulingOperations, 'scheduleSave'>
  ) {}

  importStayedTabs({
    migrationId,
    worktreeId,
    session
  }: OrcadStayedTabsImport): OrcadStayedTabsImportResult {
    const { state } = this.runtime
    const target = hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID })
    const imported = this.metadata.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    if (imported?.stayedTabsFromMigration === migrationId) {
      return { state: 'already-imported' }
    }
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const holdsMigration = [
      ...(state.orcadMigrationImportReceipts ?? []),
      ...(state.orcadMigrationEvictedReceipts ?? [])
    ].some((receipt) => receipt.migrationId === migrationId)
    const holdsRepo = state.repos.some(
      (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
    if (!holdsMigration || !holdsRepo) {
      throw new Error('orcad_migration_stayed_tabs_scope_invalid')
    }
    applyPreparedOrcadMigrationWorkspaceSession(
      { incoming: session, merged: withStayedTabs(state.workspaceSession, session, worktreeId) },
      state
    )
    this.scheduling.scheduleSave([WORKSPACE_SESSION_DOMAINS[0]], LOCAL_EXECUTION_HOST_ID)
    this.metadata.setWorktreeMeta(target, { stayedTabsFromMigration: migrationId })
    return { state: 'imported' }
  }
}
