import { defineMethod } from '../../core'
import { readCallerStoreInstallationId } from '../../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../../persistence/loading-store/user-data-path'
import {
  resolveWorktreeCatalogSnapshot,
  WorktreeCatalogRowHashes
} from '../../workspace-client-views/worktree-catalog-snapshot'
import { coarsenWorktreePsActivity } from '../../workspace-client-views/worktree-ps-coarse-activity'
import { markWorktreePsOtherClientRows } from '../../workspace-client-views/worktree-ps-other-client-marks'
import { supportsWorktreeVisibilitySourceDefaults } from '../../workspace-client-views/worktree-visibility-client-capability'
import {
  projectWorktreeListRemovals,
  projectWorktreePsRemovals
} from '../../workspace-client-views/worktree-removal-marker-projection'
import { snapshotPendingWorktreeRemovals } from '../../../../workspaces/removal/worktree-removal-listing'
import {
  WorktreeDetectedListParams,
  WorktreeListParams,
  WorktreePsParams
} from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { teammateWorkspaceLists } from '../../../../bots/team-share/teammate-workspace-view'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'

const worktreePsRowHashes = new WorktreeCatalogRowHashes()

export const WORKTREE_CATALOG_METHODS = [
  defineMethod({
    name: 'worktree.ps',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreePsParams,
    handler: async (params, context) => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const teammate = await teammateWorkspaceLists(context)
      const oneShot = params.afterSnapshotId === undefined && params.acceptRowDelta !== true
      const listed = markWorktreePsOtherClientRows(
        projectWorktreePsRemovals(
          await context.runtime.getWorktreePs(
            // A teammate's page is cut after filtering, so the owner's rows never use it up.
            teammate ? Number.MAX_SAFE_INTEGER : params.limit,
            supportsWorktreeVisibilitySourceDefaults(
              context,
              params.supportsWorktreeVisibilitySourceDefaults
            ),
            params.includeAgentWait === true,
            undefined,
            {
              viewer: callerTabPerson(context.callerScope),
              // The window can show a path on another server that this caller cannot access.
              includeShownWorkspace:
                oneShot &&
                context.caller?.kind === 'local-cli' &&
                (context.callerScope?.kind ?? 'owner') === 'owner' &&
                !context.plugin
            }
          ),
          context,
          pendingAtScan
        ),
        context
      )
      // Before snapshotting, so a teammate's deltas are taken against their own rows.
      const result = teammate ? teammate.psRows(listed, params.limit) : listed
      // Why: legacy callers keep exact activity; only snapshot pollers are coarsened.
      if (oneShot) {
        // One-shot reads (CLI) backfill uncached linked PRs for the next read; snapshot pollers don't.
        void context.runtime.hostPRCache?.backfill().catch(() => undefined)
        // A reader of several hosts joins their cross-machine parents by it (`worktree ps --since`).
        // The id only decorates rows; a host that can't read it still lists them.
        const installationId = await Promise.resolve()
          .then(() =>
            readCallerStoreInstallationId(
              context.runtime.getRuntimeId(),
              getCanonicalUserDataPath()
            )
          )
          .catch(() => undefined)
        return installationId ? { ...result, installationId } : result
      }
      // Why: pollers get activity at poll-friendly granularity so the id survives terminal output.
      return resolveWorktreeCatalogSnapshot(
        coarsenWorktreePsActivity(result),
        params,
        worktreePsRowHashes
      )
    }
  }),
  defineMethod({
    name: 'worktree.list',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeListParams,
    handler: async (params, context) => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      return projectWorktreeListRemovals(
        await context.runtime.listManagedWorktrees(
          params.repo,
          params.limit,
          supportsWorktreeVisibilitySourceDefaults(context)
        ),
        context,
        pendingAtScan
      )
    }
  }),
  defineMethod({
    name: 'worktree.listRetiredNames',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeDetectedListParams,
    handler: async (params, { runtime }) => runtime.listRetiredWorktreeNames(params.repo)
  }),
  defineMethod({
    name: 'worktree.detectedList',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeDetectedListParams,
    handler: async (params, context) => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      return projectWorktreeListRemovals(
        await context.runtime.listDetectedManagedWorktrees(
          params.repo,
          undefined,
          supportsWorktreeVisibilitySourceDefaults(context),
          params.acceptRepoCatalogKind === true
        ),
        context,
        pendingAtScan
      )
    }
  })
]
