import type { Bot } from '#shared/bot-types'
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
import type { BotItemsBotFolders } from '../../../bots/items/bot-items-cleanup-holds-read'
import type { BotItemsRemote } from '../../../bots/items/bot-items-ops'
import { botHomeSpellings } from '../../../bots/workspaces/bot-home'
import type { BotItemsCleanupHolds } from './workspace-cleanup-bot-holds'

export function readBotItemsBotFolders(
  bots: readonly Pick<Bot, 'id' | 'folder'>[]
): Promise<BotItemsBotFolders[]> {
  return Promise.all(
    bots
      .filter((bot) => bot.folder)
      .map(async (bot) => ({ botId: bot.id, folders: await botHomeSpellings(bot) }))
  )
}

/** Queries bot-items active holds strictly from `active_item_links`; fails closed on error or missing table. */
export async function readBotItemsCleanupHolds(args: {
  existingStore: (() => Promise<Pick<BotItemsRemote, 'activeCleanupHolds'> | null>) | undefined
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  worktreePaths?: readonly string[]
  /** Read only when file links are asked about. */
  readBotFolders: () => Promise<readonly BotItemsBotFolders[]>
  includeFiles?: boolean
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
    !args.includeFiles
  ) {
    return {
      status: 'ok',
      dispatches: new Set(),
      owedMailDispatches: new Set(),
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
      ...(hasWorktreePaths || args.includeFiles ? { botFolders: await args.readBotFolders() } : {}),
      ...(args.includeFiles ? { includeFiles: true } : {})
    })
    if (!result.verified) {
      return { status: 'unverified' }
    }
    return {
      status: 'ok',
      dispatches: new Set(result.dispatches),
      owedMailDispatches: new Set(result.owedMailDispatches),
      prsLower: new Set(result.prs.map((pr) => pr.toLowerCase())),
      automations: new Set(result.automations),
      heldWorktreePaths: new Set(result.heldWorktreePaths ?? []),
      filePaths: result.files
    }
  } catch (error) {
    console.warn('[workspace-cleanup] Bot items hold query failed; holding candidates', error)
    return { status: 'unverified' }
  }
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
}) {
  const { store, prCache, worktrees, repos, orchestrationSnapshot } = args
  const orchestrationByWorktreeId =
    orchestrationSnapshot.status === 'ok' ? orchestrationSnapshot.byWorktreeId : null
  const dispatches = new Set<string>()
  const prs = new Set<string>()
  const automations = new Set<string>()
  for (const summary of worktrees) {
    const repo = repos.get(summary.repoId)!
    for (const id of orchestrationByWorktreeId?.get(summary.worktreeId)?.dispatchIds ?? []) {
      dispatches.add(id)
    }
    const hostId = summary.executionHostId ?? summary.hostId ?? getRepoExecutionHostId(repo)
    const meta = store.peekWorktreeMetaForHost(summary.worktreeId, hostId)
    if (meta?.automationProvenance) {
      automations.add(meta.automationProvenance.automationId)
    }
    for (const prRef of collectWorktreePrItemRefs(
      toWorktreeReviewView(summary.branch, meta),
      repo,
      prCache
    )) {
      prs.add(prRef)
    }
  }
  return {
    dispatches: [...dispatches],
    prs: [...prs],
    automations: [...automations],
    worktreePaths: worktrees.map((summary) => summary.path)
  }
}

export function readWorktreeBotItemsCleanupHolds(
  args: Parameters<typeof collectWorktreeBotItemsCleanupQuery>[0] & { runtime: OrcaRuntimeService }
): Promise<BotItemsCleanupHolds> {
  const botItemsHost = args.runtime.parts.bots.botItems
  return readBotItemsCleanupHolds({
    ...collectWorktreeBotItemsCleanupQuery(args),
    existingStore: botItemsHost ? () => botItemsHost.existingStore(false) : undefined,
    readBotFolders: () => readBotItemsBotFolders(args.store.getBotsWithHome())
  })
}
