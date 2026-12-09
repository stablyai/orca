// Pass-level shared state for per-repo manual Review Workspaces bot-hold snapshots.
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  buildBotAutomationIndex,
  type BotAutomationIndex
} from '../../workspaces/cleanup/workspace-cleanup-bot-holds'
import {
  collectManualScanBotHoldsSnapshot,
  readManualScanOwnInstallationId,
  type ManualScanBotHoldsSharedState,
  type ManualScanBotHoldsSnapshot,
  type WorkspaceCleanupBotHoldsRuntime
} from './workspace-cleanup-scan-bot-holds'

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
  scannedAt: number
  signal?: AbortSignal
}): ManualScanBotHoldsPass {
  const automationIndex = buildBotAutomationIndex(args.store)
  const crossStoreLineage = args.store.getAllCrossStoreWorkspaceLineage?.() ?? {}
  let ownInstallationIdPromise: Promise<string | undefined> | undefined
  const shared: ManualScanBotHoldsSharedState = {
    automationIndex,
    crossStoreLineage,
    readOwnInstallationId: () =>
      (ownInstallationIdPromise ??= readManualScanOwnInstallationId(args.runtime))
  }
  return {
    automationIndex,
    forRepo: (repo, worktrees) =>
      collectManualScanBotHoldsSnapshot({
        ...args,
        entries: worktrees.map((worktree) => ({ repo, worktree })),
        shared
      })
  }
}
