import { botItemPrRefOfUrl, parseBotItemPrRef } from '../../../shared/bots/bot-items'
import type { Repo } from '../../../shared/repository/repo-types'
import { readWorkspaceReviewPREntry } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemCleanupRefFilter } from '../../bots/bot-items-reads'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { expandOrchestrationDispatchChain } from './workspace-cleanup-bot-orchestration-reports'
import type { OrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'
import {
  readLocalWorktreeMeta,
  type DedicatedBotClassification
} from './workspace-cleanup-bot-provenance'

const MAX_LINEAGE_DEPTH = 32

/** Builds a targeted SQL/cache filter for open bot items so cleanup and removal rechecks only load matching holds. */
export function buildBotItemCleanupRefFilter(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  classifiedById: ReadonlyMap<string, DedicatedBotClassification>
  orchestration: OrchestrationBotCleanupSnapshot
  repos: ReadonlyMap<string, Repo>
  store: RuntimeStore
}): BotItemCleanupRefFilter {
  const itemUids = new Set<string>()
  const dispatchRefs = new Set<string>()
  const prNumbers = new Set<number>()
  const urlRefs = new Set<string>()
  const automationRefs = new Set<string>()
  const worktreePaths = new Set<string>()
  const prCache = args.store.getGitHubCache?.()?.pr ?? {}

  const addPr = (number?: number, url?: string): void => {
    if (typeof number === 'number' && Number.isInteger(number) && number > 0) {
      prNumbers.add(number)
    }
    if (!url) {
      return
    }
    const trimmed = url.trim()
    if (!trimmed) {
      return
    }
    urlRefs.add(trimmed)
    const canonical = botItemPrRefOfUrl(trimmed)
    const parsed = canonical ? parseBotItemPrRef(canonical) : null
    if (parsed && parsed.number > 0) {
      prNumbers.add(parsed.number)
    }
  }

  for (const summary of args.summaries) {
    const classified = args.classifiedById.get(summary.worktreeId)
    if (!classified?.isBotWorkspace) {
      continue
    }
    if (summary.path) {
      worktreePaths.add(summary.path)
    }
    if (classified.automationId) {
      automationRefs.add(classified.automationId)
    }
    for (const uid of args.orchestration.itemUidsByWorktree.get(summary.worktreeId) ?? []) {
      itemUids.add(uid)
    }
    const dispatchIds = args.orchestration.dispatchesByWorktree.get(summary.worktreeId)
    if (dispatchIds?.size) {
      for (const id of expandOrchestrationDispatchChain(
        dispatchIds,
        args.orchestration.followUpParents,
        MAX_LINEAGE_DEPTH
      )) {
        dispatchRefs.add(id)
      }
    }
    if (summary.linkedPR) {
      addPr(summary.linkedPR.number, summary.linkedPR.url)
    }
    const meta = readLocalWorktreeMeta(args.store, summary.worktreeId)
    const cached = readWorkspaceReviewPREntry(
      {
        branch: summary.branch,
        linkedPR: summary.linkedPR?.number ?? null,
        suppressedGitHubPR: meta?.suppressedGitHubPR
      },
      args.repos.get(summary.repoId),
      prCache
    )?.data
    if (cached) {
      addPr(cached.number, cached.url)
    }
    for (const item of meta?.linkedItems ?? []) {
      if (item.type === 'pr' || item.type === 'mr') {
        addPr(item.number, item.url)
      }
    }
  }

  return {
    ...(itemUids.size > 0 ? { itemUids: [...itemUids] } : {}),
    ...(dispatchRefs.size > 0 ? { dispatchRefs: [...dispatchRefs] } : {}),
    ...(prNumbers.size > 0 ? { prNumbers: [...prNumbers] } : {}),
    ...(urlRefs.size > 0 ? { urlRefs: [...urlRefs] } : {}),
    ...(automationRefs.size > 0 ? { automationRefs: [...automationRefs] } : {}),
    ...(worktreePaths.size > 0 ? { worktreePaths: [...worktreePaths] } : {})
  }
}
