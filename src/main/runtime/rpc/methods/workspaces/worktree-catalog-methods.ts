import { getExplicitWorktreeIdSelector } from '../../../workspaces/catalog/runtime-worktree-selection'
import { splitWorktreeId } from '#shared/worktree/id'
import { vmCommitsOnRemotes } from '../../../../ephemeral-vm/vm-commit-reachability'
import {
  getLocalWorktreeCatalogVersion,
  getWorktreeScanMutationRevision
} from '../../../../workspaces/catalog/local-worktree-scan-generation'
import { defineMethod, type RpcContext } from '../../core'
import type { CallerStopRemovalOutcome } from '../../../workspaces/removal/reply-before-caller-stop'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { PreservedWorktreeBranch, RemoveWorktreeResult } from '#shared/worktree/create-types'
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
} from '#shared/rpc-contract/workspaces/worktree-params'
import { agentsSeenBy } from '../../../../bots/team-share/bot-share-chats'
import { teammateWorkspaceLists } from '../../../../bots/team-share/teammate-workspace-view'
import { callerTabPerson, ownsHostReadMarks } from '../../../../bots/team-share/teammate-rules'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

const worktreePsRowHashes = new WorktreeCatalogRowHashes()

// Keep the exact branch outcome for a lost reply. A fresh listing alone cannot reconstruct it.
type RemovalReceipt = { worktreeId: string; hostId: string; result: RemoveWorktreeResult }
type PendingReceipt = Promise<RemovalReceipt | undefined>
const removalReceipts = new WeakMap<
  RpcContext['runtime'],
  BoundedMap<string, RemovalReceipt | PendingReceipt>
>()

function receiptKey(context: RpcContext, id: string): string {
  return JSON.stringify([context.pairedDeviceId, id])
}

// Older clients may apply always-delete to any saved commit, even on a recovered reply.
function legacyPreservedBranch<T extends PreservedWorktreeBranch>(branch: T) {
  if (branch.reason !== 'unverified') {
    return branch
  }
  const { head: _head, cleanupId: _cleanupId, ...rest } = branch
  return rest
}

export async function worktreeRemovalReply(
  context: RpcContext,
  worktree: string | { selector: string; receiptId?: string },
  hostId: string | undefined,
  removal: Promise<CallerStopRemovalOutcome<RemoveWorktreeResult>>,
  supportsManualBranchRetry = false
) {
  const selector = typeof worktree === 'string' ? worktree : worktree.selector
  // Parse id: selectors for repo stamping; resolving again scans and rejects ids shared by hosts. Leave other selectors unstamped.
  const explicitWorktreeId = getExplicitWorktreeIdSelector(selector)
  const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
  const reply = removal.then((outcome) => {
    if (outcome.kind === 'accepted') {
      return { ...outcome.fields, removed: false, removing: true, stopsCaller: true } as const
    }
    const { result } = outcome
    const { preservedBranch, nestedPreservedBranches } = result
    return {
      removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
      ...result,
      ...(preservedBranch
        ? {
            preservedBranchRuntimeId: context.runtime.parts.host.getRuntimeId(),
            preservedBranch: supportsManualBranchRetry
              ? preservedBranch
              : legacyPreservedBranch(preservedBranch)
          }
        : {}),
      ...(!supportsManualBranchRetry && nestedPreservedBranches
        ? { nestedPreservedBranches: nestedPreservedBranches.map(legacyPreservedBranch) }
        : {}),
      ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
    }
  })
  if (typeof worktree !== 'string' && worktree.receiptId && explicitWorktreeId && hostId) {
    let receipts = removalReceipts.get(context.runtime)
    if (!receipts) {
      receipts = new BoundedMap({
        maxEntries: 128,
        maxBytes: 4 * 1024 * 1024,
        sizeOf: (item) =>
          item instanceof Promise
            ? 256
            : 256 +
              item.worktreeId.length * 2 +
              (item.result.warning?.length ?? 0) * 2 +
              1024 *
                ((item.result.nestedPreservedBranches?.length ?? 0) +
                  (item.result.nestedBranchRecoveries?.length ?? 0))
      })
      removalReceipts.set(context.runtime, receipts)
    }
    const key = receiptKey(context, worktree.receiptId)
    // Git may unlist a checkout before the branch decision is made. Let recovery join that deletion.
    const pending = reply.then(
      (result) => (result.removed ? { worktreeId: explicitWorktreeId, hostId, result } : undefined),
      () => undefined
    )
    receipts.set(key, pending)
    const receipt = await pending
    if (receipts.peek(key) === pending) {
      receipts.delete(key)
      if (receipt) {
        receipts.set(key, receipt)
      }
    }
  }
  return reply
}

export const WORKTREE_CATALOG_METHODS = [
  defineMethod({
    name: 'worktree.ps',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: WorktreePsParams,
    handler: async (params, context) => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const teammate = await teammateWorkspaceLists(context)
      const listed = markWorktreePsOtherClientRows(
        projectWorktreePsRemovals(
          await context.runtime.parts.overview.getWorktreePs(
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
              seesAgent: agentsSeenBy(context),
              includeEmptyChats: true,
              includeAgentObservation: params.includeAgentObservation,
              hostReadMarks: ownsHostReadMarks(context.callerScope)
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
      if (params.afterSnapshotId === undefined && params.acceptRowDelta !== true) {
        // One-shot reads (CLI) backfill uncached linked PRs for the next read; snapshot pollers don't.
        void context.runtime.parts.commands.hostPRCache?.backfill().catch(() => undefined)
        // A reader of several hosts joins their cross-machine parents by it (`worktree ps --since`).
        // The id only decorates rows; a host that can't read it still lists them.
        const installationId = await Promise.resolve()
          .then(() =>
            readCallerStoreInstallationId(
              context.runtime.parts.host.getRuntimeId(),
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
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: WorktreeListParams,
    handler: async (params, context) => {
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const cleanupRepoId = params.vmCleanupFor && splitWorktreeId(params.vmCleanupFor)?.repoId
      const before = cleanupRepoId && getWorktreeScanMutationRevision()
      const catalog = context.runtime.parts.catalog
      const result = projectWorktreeListRemovals(
        await catalog.listManagedWorktrees(
          params.repo,
          params.limit,
          supportsWorktreeVisibilitySourceDefaults(context)
        ),
        context,
        pendingAtScan
      )
      if (
        cleanupRepoId &&
        !params.repo &&
        params.limit === undefined &&
        context.callerScope?.kind !== 'bot-share' &&
        !result.truncated &&
        result.worktrees.length === 1 &&
        result.worktrees[0].isMainWorktree &&
        result.worktrees[0].repoId === cleanupRepoId &&
        (await vmCommitsOnRemotes(catalog.listRepos(), cleanupRepoId)) &&
        before === getWorktreeScanMutationRevision()
      ) {
        return { ...result, vmCommitsOnRemotes: true as const }
      }
      return result
    }
  }),
  defineMethod({
    name: 'worktree.listRetiredNames',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeDetectedListParams,
    handler: async (params, { runtime }) =>
      runtime.parts.catalog.listRetiredWorktreeNames(params.repo)
  }),
  defineMethod({
    name: 'worktree.detectedList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: WorktreeDetectedListParams,
    handler: async (params, context) => {
      const removalReceipt = params.removalReceiptId
        ? await removalReceipts
            .get(context.runtime)
            ?.get(receiptKey(context, params.removalReceiptId))
        : undefined
      const pendingAtScan = snapshotPendingWorktreeRemovals()
      const result = projectWorktreeListRemovals(
        await context.runtime.parts.catalog.listDetectedManagedWorktrees(
          params.repo,
          undefined,
          supportsWorktreeVisibilitySourceDefaults(context),
          params.acceptRepoCatalogKind === true
        ),
        context,
        pendingAtScan
      )
      return removalReceipt ? { ...result, removalReceipt } : result
    }
  })
]
