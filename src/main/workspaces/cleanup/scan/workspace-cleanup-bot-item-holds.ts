import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { BotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import {
  collectWorktreePrItemRefs,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'
import type { BotItemsRemote } from '../../../bots/items/bot-items-ops'
import type { BotItemsCleanupCheckoutQuery } from '../../../bots/items/bot-items-cleanup-holds-read'
import type { BotItemsCleanupHolds } from './workspace-cleanup-bot-holds'

/** Queries bot-items active holds strictly from `active_item_links`; fails closed on error or missing table. */
export async function readBotItemsCleanupHolds(args: {
  existingStore: (() => Promise<Pick<BotItemsRemote, 'activeCleanupHolds'> | null>) | undefined
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  worktreePaths?: readonly string[]
  includeFiles?: boolean
  checkouts?: readonly BotItemsCleanupCheckoutQuery[]
}): Promise<BotItemsCleanupHolds> {
  if (!args.existingStore) {
    return { status: 'absent' }
  }
  let store: Pick<BotItemsRemote, 'activeCleanupHolds'> | null
  try {
    store = await args.existingStore()
  } catch (error) {
    console.warn('[workspace-cleanup] Bot items store unreadable; holding candidates', error)
    return { status: 'unverified' }
  }
  if (!store) {
    return { status: 'absent' }
  }
  const hasWorktreePaths = (args.worktreePaths?.length ?? 0) > 0
  if (
    args.dispatches.length === 0 &&
    args.prs.length === 0 &&
    args.automations.length === 0 &&
    !hasWorktreePaths &&
    !args.includeFiles &&
    !(args.checkouts?.length ?? 0)
  ) {
    return {
      status: 'ok',
      dispatches: new Set(),
      prsLower: new Set(),
      automations: new Set(),
      heldWorktreePaths: new Set(),
      filePaths: []
    }
  }
  try {
    const result = await store.activeCleanupHolds({
      dispatches: args.dispatches,
      prs: args.prs,
      automations: args.automations,
      ...(hasWorktreePaths ? { worktreePaths: args.worktreePaths } : {}),
      ...(args.includeFiles ? { includeFiles: true } : {}),
      ...(args.checkouts?.length ? { checkouts: args.checkouts } : {})
    })
    if (!result.verified) {
      return { status: 'unverified' }
    }
    const byWorktreePath = result.byCheckout
      ? new Map(
          Object.entries(result.byCheckout).map(([path, holds]) => [
            path,
            {
              dispatches: new Set(holds.dispatches),
              prsLower: new Set(holds.prs.map((pr) => pr.toLowerCase())),
              automations: new Set(holds.automations)
            }
          ])
        )
      : undefined
    const scoped = result.byCheckout ? Object.values(result.byCheckout) : null
    return {
      status: 'ok',
      dispatches: new Set(scoped ? scoped.flatMap((holds) => holds.dispatches) : result.dispatches),
      prsLower: new Set(
        scoped
          ? scoped.flatMap((holds) => holds.prs.map((pr) => pr.toLowerCase()))
          : result.prs.map((pr) => pr.toLowerCase())
      ),
      automations: new Set(
        scoped ? scoped.flatMap((holds) => holds.automations) : result.automations
      ),
      ...(byWorktreePath ? { byWorktreePath } : {}),
      heldWorktreePaths: new Set(result.heldWorktreePaths ?? []),
      filePaths: result.files
    }
  } catch (error) {
    console.warn('[workspace-cleanup] Bot items hold query failed; holding candidates', error)
    return { status: 'unverified' }
  }
}

export type WorktreeBotItemsCleanupQuery = {
  dispatches: string[]
  prs: string[]
  automations: string[]
  worktreePaths: string[]
  checkouts: BotItemsCleanupCheckoutQuery[]
}

export function collectWorktreeBotItemsCleanupQuery(args: {
  store: RuntimeStore
  prCache: PRCacheView<PRInfo>
  worktrees: readonly (Pick<
    RuntimeWorktreePsSummary,
    'worktreeId' | 'repoId' | 'branch' | 'path' | 'hostId'
  > & { executionHostId?: ExecutionHostId })[]
  repos: ReadonlyMap<string, Repo>
  orchestrationSnapshot: BotOrchestrationSnapshot
}): WorktreeBotItemsCleanupQuery {
  const { store, prCache, worktrees, repos, orchestrationSnapshot } = args
  const orchestrationByWorktreeId =
    orchestrationSnapshot.status === 'ok' ? orchestrationSnapshot.byWorktreeId : null
  const dispatches = new Set<string>()
  const prs = new Set<string>()
  const automations = new Set<string>()
  const checkouts: BotItemsCleanupCheckoutQuery[] = []
  for (const summary of worktrees) {
    const repo = repos.get(summary.repoId)!
    const checkoutDispatches = new Set<string>()
    for (const id of orchestrationByWorktreeId?.get(summary.worktreeId)?.dispatchIds ?? []) {
      dispatches.add(id)
      checkoutDispatches.add(id)
    }
    const hostId = summary.executionHostId ?? summary.hostId ?? getRepoExecutionHostId(repo)
    const meta = store.peekWorktreeMetaForHost(summary.worktreeId, hostId)
    const checkoutAutomations = new Set<string>()
    if (meta?.automationProvenance) {
      automations.add(meta.automationProvenance.automationId)
      checkoutAutomations.add(meta.automationProvenance.automationId)
    }
    const checkoutPrs = collectWorktreePrItemRefs(
      toWorktreeReviewView(summary.branch, meta),
      repo,
      prCache
    )
    for (const prRef of checkoutPrs) {
      prs.add(prRef)
    }
    checkouts.push({
      path: summary.path,
      dispatches: [...checkoutDispatches],
      prs: checkoutPrs,
      automations: [...checkoutAutomations]
    })
  }
  return {
    dispatches: [...dispatches],
    prs: [...prs],
    automations: [...automations],
    worktreePaths: worktrees.map((summary) => summary.path),
    checkouts
  }
}

export function readWorktreeBotItemsCleanupHolds(
  args: Parameters<typeof collectWorktreeBotItemsCleanupQuery>[0] & { runtime: OrcaRuntimeService }
): Promise<BotItemsCleanupHolds> {
  const botItemsHost = args.runtime.parts.bots.botItems
  return readBotItemsCleanupHolds({
    ...collectWorktreeBotItemsCleanupQuery(args),
    existingStore: botItemsHost ? () => botItemsHost.existingStore(false) : undefined
  })
}
