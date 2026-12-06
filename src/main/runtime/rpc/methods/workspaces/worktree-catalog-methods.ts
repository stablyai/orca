import type * as z from 'zod'
import { defineMethod, type RpcContext } from '../../core'
import {
  fitsWorktreePage,
  serializeWorktreePageRow,
  WorktreePageError
} from '../../workspace-client-views/worktree-catalog-page-wire'
import { contentSnapshotId } from '../../workspace-client-views/content-snapshot-id'
import { WORKTREE_PS_PAGED_LIMIT } from '../../../../../shared/worktree/catalog/worktree-catalog-pages'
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
const pagedWorktreePsRowHashes = new WorktreeCatalogRowHashes()

type WorktreePsParamsValue = z.output<typeof WorktreePsParams>

/** A paged worktree.ps: a continue reads a frozen cursor and never scans; a start freezes one. */
async function pagedWorktreePs(
  params: WorktreePsParamsValue,
  page: NonNullable<WorktreePsParamsValue['page']>,
  context: RpcContext
): Promise<unknown> {
  const pages = context.worktreeCatalogPages
  const deviceId = context.pairedDeviceId
  const connectionId = context.connectionId
  const requestId = context.requestId
  const holdReply = context.holdWorktreePageReply
  if (!pages || !deviceId || !connectionId || requestId === undefined || !holdReply) {
    throw new WorktreePageError('page_owner_required')
  }
  const runtimeId = context.runtime.getRuntimeId()
  try {
    if ('cursor' in page) {
      return pages.continue({
        deviceId,
        connectionId,
        cursor: page.cursor,
        offset: page.offset,
        requestId,
        runtimeId,
        holdReply
      })
    }
    holdReply(pages.reserveReply(page.maxBytes))
    const owner = { deviceId, connectionId, reader: page.reader }
    // Reserved before the scan, so concurrent starts are refused before they do the work.
    const build = pages.beginBuild(owner)
    try {
      // Paging is the owner's own catalog; a teammate's filtered view keeps the unpaged read.
      if (await teammateWorkspaceLists(context)) {
        throw new WorktreePageError('page_owner_required')
      }
      pages.assertBuildCurrent(build, context.signal)
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const { coverage, ...listed } = await context.runtime.getWorktreePs(
        WORKTREE_PS_PAGED_LIMIT,
        supportsWorktreeVisibilitySourceDefaults(
          context,
          params.supportsWorktreeVisibilitySourceDefaults
        ),
        false,
        undefined,
        { viewer: callerTabPerson(context.callerScope), includeCoverage: true }
      )
      pages.assertBuildCurrent(build, context.signal)
      const result = coarsenWorktreePsActivity(
        markWorktreePsOtherClientRows(
          projectWorktreePsRemovals(listed, context, pendingAtScan),
          context
        )
      )
      const { worktrees, ...envelope } = result
      const enumerated = worktrees.length
      const coverageHeader = coverage ?? {
        current: [],
        lastStored: [],
        unknown: [],
        registrations: [],
        overflow: true
      }
      const header = { ...envelope, enumerated, coverage: coverageHeader }
      const snapshot = resolveWorktreeCatalogSnapshot(
        result,
        { afterSnapshotId: params.afterSnapshotId ?? null, acceptRowDelta: true },
        pagedWorktreePsRowHashes,
        {
          snapshotId: (id) => contentSnapshotId(`${id}\n${JSON.stringify(header)}`),
          serializeRow: (row, index) =>
            serializeWorktreePageRow(row, index, page.maxBytes, page.maxBytes).serialized
        }
      )
      const terminal = {
        ...snapshot,
        ...('unchanged' in snapshot ? {} : { enumerated, coverage: coverageHeader }),
        page: { done: true, maxBytes: page.maxBytes }
      }
      if (fitsWorktreePage(requestId, runtimeId, terminal, page.maxBytes)) {
        pages.completeBuild(build, context.signal)
        return terminal
      }
      // Too large for one reply (a large delta included): page the full catalog instead.
      return pages.publish({
        build,
        owner,
        requestId,
        runtimeId,
        maxBytes: page.maxBytes,
        snapshotId: snapshot.snapshotId,
        envelope: header,
        rows: worktrees,
        signal: context.signal
      })
    } finally {
      pages.endBuild(build)
    }
  } catch (error) {
    // Only bounded paging refusals leave a paged read; nothing else's free text does.
    throw error instanceof WorktreePageError ? error : new WorktreePageError('page_internal')
  }
}

export const WORKTREE_CATALOG_METHODS = [
  defineMethod({
    name: 'worktree.ps',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreePsParams,
    handler: async (params, context) => {
      if (params.page) {
        return await pagedWorktreePs(params, params.page, context)
      }
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const teammate = await teammateWorkspaceLists(context)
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
            { viewer: callerTabPerson(context.callerScope) }
          ),
          context,
          pendingAtScan
        ),
        context
      )
      // Before snapshotting, so a teammate's deltas are taken against their own rows.
      const result = teammate ? teammate.psRows(listed, params.limit) : listed
      // Why: legacy callers keep exact activity; only snapshot pollers are coarsened.
      if (params.afterSnapshotId === undefined && params.acceptRowDelta !== true) {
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
