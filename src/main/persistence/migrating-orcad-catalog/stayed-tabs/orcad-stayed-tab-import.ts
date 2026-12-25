import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type {
  OrcadStayedTabsRequest,
  OrcadStayedTabsImportResult
} from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../../loading-store/profile-writing/write-scheduling'
import type { MetadataLineageOperations } from '../../loading-store/workspace-lineage/metadata-lineage-operations'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import { applyPreparedOrcadMigrationWorkspaceSession } from '../destination/orcad-destination-workspace-session'
import { takeStayedTabs } from './orcad-stayed-tabs-intake'
import { withStayedTabs } from './orcad-stayed-tabs-merge'

/** Beyond this a repeat gets no list, which the sender reads as unknown. */
const MAX_KEPT_ANSWER_LENGTH = 32 * 1024

/** The workspace's own metadata row is the receipt, so it goes with the workspace. */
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
  }: OrcadStayedTabsRequest): OrcadStayedTabsImportResult {
    const { state } = this.runtime
    const target = hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID })
    const imported = this.metadata.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    if (imported?.stayedTabsFromMigration === migrationId) {
      const notTaken = imported.stayedTabsNotTaken
      return { state: 'already-imported', ...(notTaken ? { notTaken } : {}) }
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
    const intake = takeStayedTabs(session, worktreeId, state.workspaceSession)
    const { merged, notTaken } = withStayedTabs(state.workspaceSession, intake.session, worktreeId)
    applyPreparedOrcadMigrationWorkspaceSession({ incoming: intake.session, merged }, state)
    this.scheduling.scheduleSave([WORKSPACE_SESSION_DOMAINS[0]], LOCAL_EXECUTION_HOST_ID)
    const leftOut = [...intake.notTaken, ...notTaken]
    const isKept = JSON.stringify(leftOut).length <= MAX_KEPT_ANSWER_LENGTH
    this.metadata.setWorktreeMeta(target, {
      stayedTabsFromMigration: migrationId,
      stayedTabsNotTaken: isKept ? leftOut : undefined
    })
    return { state: 'imported', notTaken: leftOut }
  }
}
