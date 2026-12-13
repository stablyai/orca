// Pass-level shared state for per-repo manual Review Workspaces bot-hold snapshots.
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { WorkspaceCleanupGiteaReviews } from '../../workspaces/cleanup/workspace-cleanup-gitea-review'
import {
  buildBotAutomationIndex,
  type BotAutomationIndex
} from '../../workspaces/cleanup/workspace-cleanup-bot-holds'
import {
  collectManualScanBotHoldsSnapshot,
  readManualScanBotHomeKeys,
  readManualScanOwnInstallationId,
  type ManualScanBotHoldsSharedState,
  type ManualScanBotHoldsSnapshot,
  type WorkspaceCleanupBotHoldsRuntime
} from './workspace-cleanup-scan-bot-holds'

/** Resolves an orchestration DB getter at most once per scan pass, preserving null and fail-closed errors. */
export function memoizeOrchestrationDbGetter(
  getter: (() => OrchestrationDb | null) | undefined
): (() => OrchestrationDb | null) | undefined {
  if (!getter) {
    return undefined
  }
  let settled: { ok: true; db: OrchestrationDb | null } | { ok: false; error: unknown } | undefined
  return () => {
    if (!settled) {
      try {
        settled = { ok: true, db: getter() }
      } catch (error) {
        settled = { ok: false, error }
      }
    }
    if (!settled.ok) {
      throw settled.error
    }
    return settled.db
  }
}

export type ManualScanBotHoldsPass = {
  automationIndex: BotAutomationIndex
  forRepo: (
    repo: Repo,
    worktrees: readonly Worktree[]
  ) => Promise<ManualScanBotHoldsSnapshot | null>
}

/** Shares pass-level bot metadata across repos so each repo streams rows as soon as its own holds resolve. */
export function createManualScanBotHoldsPass(args: {
  store: RuntimeStore
  runtime: WorkspaceCleanupBotHoldsRuntime
  getOrchestrationDb?: () => OrchestrationDb | null
  prCache: PRCacheView<PRInfo>
  giteaReviews?: WorkspaceCleanupGiteaReviews
  scannedAt: number
  signal?: AbortSignal
}): ManualScanBotHoldsPass {
  const automationIndex = buildBotAutomationIndex(args.store)
  const crossStoreLineage = args.store.getAllCrossStoreWorkspaceLineage?.() ?? {}
  const getOrchestrationDb =
    memoizeOrchestrationDbGetter(
      args.getOrchestrationDb ??
        (args.runtime.getExistingOrchestrationDb
          ? () => args.runtime.getExistingOrchestrationDb!()
          : undefined)
    ) ?? (() => null)
  let ownInstallationIdPromise: Promise<string | undefined> | undefined
  let botHomeKeys: ReadonlySet<string> | undefined
  let existingBotItemsStorePromise:
    | Promise<Pick<BotItemsRemote, 'activeCleanupHolds'> | null>
    | undefined
  const readExistingBotItemsStore = args.runtime.botItems
    ? () => {
        if (!existingBotItemsStorePromise) {
          try {
            existingBotItemsStorePromise = args.runtime.botItems!.existingStore(false)
          } catch (error) {
            existingBotItemsStorePromise = Promise.reject(error)
          }
          // Observe rejections so an aborted lane never leaves an unhandled rejection.
          void existingBotItemsStorePromise.catch(() => {})
        }
        return existingBotItemsStorePromise
      }
    : undefined
  const shared: ManualScanBotHoldsSharedState = {
    automationIndex,
    crossStoreLineage,
    readOwnInstallationId: () =>
      (ownInstallationIdPromise ??= readManualScanOwnInstallationId(args.runtime)),
    readBotHomeKeys: () => (botHomeKeys ??= readManualScanBotHomeKeys(args.store, args.runtime)),
    readExistingBotItemsStore
  }
  return {
    automationIndex,
    forRepo: (repo, worktrees) =>
      collectManualScanBotHoldsSnapshot({
        ...args,
        getOrchestrationDb,
        entries: worktrees.map((worktree) => ({ repo, worktree })),
        shared
      })
  }
}
