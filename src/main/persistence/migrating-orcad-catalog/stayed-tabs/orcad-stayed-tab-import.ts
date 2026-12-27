import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type {
  OrcadStayedTabNotTaken,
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
import { onlyTabsHeldBack, stillLeftOut, takeStayedTabs } from './orcad-stayed-tabs-intake'
import { hasTabs, withStayedTabs } from './orcad-stayed-tabs-merge'

/** Beyond this the sender gets no list, which it reads as unknown. */
const MAX_KEPT_ANSWER_LENGTH = 32 * 1024

/** The sender counts an open file as arrived, so only those entries may go to make the list fit. */
function keptAnswer(leftOut: OrcadStayedTabNotTaken[]): OrcadStayedTabNotTaken[] | undefined {
  return [leftOut, leftOut.filter(({ reason }) => reason !== 'already-open')].find(
    (list) => JSON.stringify(list).length <= MAX_KEPT_ANSWER_LENGTH
  )
}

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
    const receipt = this.metadata.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    const isRepeat = receipt?.stayedTabsFromMigration === migrationId
    const earlier = isRepeat ? receipt.stayedTabsNotTaken : undefined
    // A repeat takes only what waited for the workspace's own tabs to be closed.
    const canTakeRest =
      earlier?.some(({ reason }) => reason === 'has-own-tabs') === true &&
      !hasTabs(state.workspaceSession, worktreeId)
    if (isRepeat && !canTakeRest) {
      return { state: 'already-imported', ...(earlier ? { notTaken: earlier } : {}) }
    }
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const holdsMigration = [
      ...(state.orcadMigrationImportReceipts ?? []),
      ...(state.orcadMigrationEvictedReceipts ?? [])
    ].some((entry) => entry.migrationId === migrationId)
    const holdsRepo = state.repos.some(
      (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
    if (!holdsMigration || !holdsRepo) {
      throw new Error('orcad_migration_stayed_tabs_scope_invalid')
    }
    const intake = takeStayedTabs(session, worktreeId, state.workspaceSession)
    const incoming = earlier
      ? onlyTabsHeldBack(intake.session, worktreeId, earlier)
      : intake.session
    const { merged, notTaken } = withStayedTabs(state.workspaceSession, incoming, worktreeId)
    applyPreparedOrcadMigrationWorkspaceSession({ incoming, merged }, state)
    this.scheduling.scheduleSave([WORKSPACE_SESSION_DOMAINS[0]], LOCAL_EXECUTION_HOST_ID)
    const leftOut = earlier ? stillLeftOut(earlier, incoming) : [...intake.notTaken, ...notTaken]
    const kept = keptAnswer(leftOut)
    this.metadata.setWorktreeMeta(target, {
      stayedTabsFromMigration: migrationId,
      stayedTabsNotTaken: kept
    })
    // Never more than a repeat could answer: held-back tabs named here must be able to come later.
    return { state: 'imported', ...(kept ? { notTaken: kept } : {}) }
  }
}
