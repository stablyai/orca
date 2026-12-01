import {
  botItemPrRefOfUrl,
  isOpenBotItemStatus,
  parseBotItemPrRef
} from '../../../shared/bots/bot-items'
import { usageLimitStopOf } from '../../../shared/bots/bot-usage-limit-stop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  UNCACHED_LINKED_PR_STATE,
  type RuntimeWorktreePsSummary
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { buildBotWorktreeFileHoldMap } from './workspace-cleanup-bot-path-containment'

export { isFilePathInsideWorktree } from './workspace-cleanup-bot-path-containment'

type ParsedPrRef = { repo: string | null; number: number }

export type BotItemHoldIndex = {
  byUid: Map<string, BotItemCleanupRef>
  byDispatch: Map<string, BotItemCleanupRef[]>
  byPrNumber: Map<number, { item: BotItemCleanupRef; repo: string | null }[]>
  byAutomation: Map<string, BotItemCleanupRef[]>
  byWorktreeFile: Map<string, Set<BotItemCleanupRef>>
}

function parseLinkPrRef(kind: string, ref: string): ParsedPrRef | null {
  if (kind === 'pr') {
    const canonical = parseBotItemPrRef(ref)
    if (canonical) {
      return { repo: canonical.repo.toLowerCase(), number: canonical.number }
    }
  }
  if (kind === 'pr' || kind === 'url') {
    const fromUrl = botItemPrRefOfUrl(ref)
    if (fromUrl) {
      const parsed = parseBotItemPrRef(fromUrl)
      if (parsed) {
        return { repo: parsed.repo.toLowerCase(), number: parsed.number }
      }
    }
    if (kind === 'pr') {
      const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(ref.trim())
      if (match) {
        return { repo: null, number: Number(match[1]) }
      }
    }
  }
  return null
}

function addMapList<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  list.push(value)
}

/** Builds an O(items + worktrees + fileLinks × pathDepth) hold index once per cleanup evaluation. */
export function buildBotItemHoldIndex(
  openBotItems: readonly BotItemCleanupRef[],
  summaries: readonly Pick<RuntimeWorktreePsSummary, 'worktreeId' | 'path'>[]
): BotItemHoldIndex {
  const index: BotItemHoldIndex = {
    byUid: new Map(),
    byDispatch: new Map(),
    byPrNumber: new Map(),
    byAutomation: new Map(),
    byWorktreeFile: buildBotWorktreeFileHoldMap(openBotItems, summaries)
  }
  for (const item of openBotItems) {
    index.byUid.set(item.uid, item)
    for (const link of item.links) {
      if (link.kind === 'dispatch') {
        addMapList(index.byDispatch, link.ref, item)
      } else if (link.kind === 'automation') {
        addMapList(index.byAutomation, link.ref, item)
      } else if (link.kind === 'pr' || link.kind === 'url') {
        const parsed = parseLinkPrRef(link.kind, link.ref)
        if (parsed) {
          addMapList(index.byPrNumber, parsed.number, { item, repo: parsed.repo })
        }
      }
    }
  }
  return index
}

/** Worktree IDs targeted by enabled `existing`-mode recurring automations that still need the checkout. */
export function buildRecurringAutomationTargetSet(store: RuntimeStore): Set<string> {
  const targets = new Set<string>()
  for (const automation of store.listAutomations?.() ?? []) {
    if (!automation.enabled || automation.workspaceMode !== 'existing' || !automation.workspaceId) {
      continue
    }
    targets.add(automation.workspaceId)
    const parsed = parseWorkspaceKey(automation.workspaceId)
    if (parsed?.type === 'worktree') {
      targets.add(parsed.worktreeId)
    }
  }
  return targets
}

/** Checks both in-memory status summary and persisted journal usage-limit wait (survives restarts). */
export async function hasUsageLimitWaitForWorktree(args: {
  summary: RuntimeWorktreePsSummary
  dispatchSessions: ReadonlySet<string> | undefined
  now: number
}): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  const sessionIds = new Set<string>()
  for (const agent of args.summary.agents) {
    if (agent.orcaSessionId) {
      sessionIds.add(agent.orcaSessionId)
    }
  }
  for (const id of args.dispatchSessions ?? []) {
    sessionIds.add(id)
  }
  const store = host.deps?.store
  if (store?.listWorkspaceSessions) {
    const listed = store.listWorkspaceSessions({
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: parseWslUncPath(args.summary.path)?.distro ?? null,
      workspaceId: args.summary.worktreeId,
      workspaceKind: 'git-worktree'
    })
    if (listed.hasUnreadable) {
      return true
    }
    for (const id of listed.sessionIds) {
      sessionIds.add(id)
    }
  }
  for (const sessionId of sessionIds) {
    const summary = host.readStatusSummary?.(sessionId)
    if (usageLimitStopOf(summary, args.now) !== null) {
      return true
    }
    if (summary === undefined && host.readUsageLimitContinue) {
      try {
        const persisted = await host.readUsageLimitContinue(sessionId)
        if (persisted && usageLimitStopOf({ usageLimitContinue: persisted }, args.now) !== null) {
          return true
        }
      } catch {
        return true
      }
    }
  }
  return false
}

function githubPrRepoFromUrl(url: string | undefined): string | null {
  if (!url) {
    return null
  }
  const canonical = botItemPrRefOfUrl(url)
  const parsed = canonical ? parseBotItemPrRef(canonical) : null
  return parsed ? parsed.repo.toLowerCase() : null
}

export function hasOpenPRHold(
  summary: RuntimeWorktreePsSummary,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  meta?: WorktreeMeta,
  closedPRCacheStale = false
): boolean {
  if (merge?.openReview) {
    return true
  }
  // Unverified non-GitHub reviews always stay held.
  if (
    summary.linkedGitLabMR ||
    meta?.linkedGitLabMR != null ||
    meta?.linkedBitbucketPR != null ||
    meta?.linkedAzureDevOpsPR != null ||
    meta?.linkedGiteaPR != null
  ) {
    return true
  }
  // Stale cached closed PRs cannot qualify until backfill re-verifies them; skip Git scan until fresh.
  if (merge === undefined && closedPRCacheStale) {
    return true
  }
  const settledNumber =
    merge?.mergedReview?.containsHead === true
      ? merge.mergedReview.number
      : merge?.closedReview?.containsHead === true
        ? merge.closedReview.number
        : null
  const verifiablePreGitNumber =
    merge === undefined &&
    summary.linkedPR &&
    (summary.linkedPR.state === 'merged' ||
      (summary.linkedPR.state === 'closed' && !closedPRCacheStale))
      ? summary.linkedPR.number
      : null
  const allowedNumber = merge !== undefined ? settledNumber : verifiablePreGitNumber
  const selectedRepo = githubPrRepoFromUrl(summary.linkedPR?.url)
  // Secondary attached reviews in `linkedItems` (any non-GitHub review, different PR number, or different repo) stay held.
  if (meta?.linkedItems?.length) {
    for (const item of meta.linkedItems) {
      if (item.type !== 'pr' && item.type !== 'mr') {
        continue
      }
      if (item.provider !== 'github' || allowedNumber === null || item.number !== allowedNumber) {
        return true
      }
      const itemRepo = githubPrRepoFromUrl(item.url)
      if (itemRepo !== null && (selectedRepo === null || itemRepo !== selectedRepo)) {
        return true
      }
    }
  }
  return Boolean(
    settledNumber === null &&
    summary.linkedPR &&
    (summary.linkedPR.state === 'open' ||
      summary.linkedPR.state === 'draft' ||
      summary.linkedPR.state === UNCACHED_LINKED_PR_STATE)
  )
}

function worktreePrRefs(
  summary: RuntimeWorktreePsSummary,
  merge: WorkspaceCleanupMergeEvidence | undefined
): { numbers: Set<number>; repo: string | null } {
  const numbers = new Set<number>()
  let repo: string | null = null
  if (summary.linkedPR?.url) {
    const canonical = botItemPrRefOfUrl(summary.linkedPR.url)
    const parsed = canonical ? parseBotItemPrRef(canonical) : null
    if (parsed) {
      repo = parsed.repo.toLowerCase()
      numbers.add(parsed.number)
    }
  }
  for (const num of [
    summary.linkedPR?.number,
    merge?.openReview?.number,
    merge?.mergedReview?.number,
    merge?.closedReview?.number
  ]) {
    if (num !== undefined) {
      numbers.add(num)
    }
  }
  return { numbers, repo }
}

export function collectBotItemHoldBlockers(args: {
  index: BotItemHoldIndex
  originItemUids: ReadonlySet<string> | undefined
  dispatchChain: ReadonlySet<string>
  summary: RuntimeWorktreePsSummary
  merge: WorkspaceCleanupMergeEvidence | undefined
  automationId: string | undefined
}): WorkspaceCleanupBlocker[] {
  const matched = new Set<BotItemCleanupRef>(args.index.byWorktreeFile.get(args.summary.worktreeId))
  for (const uid of args.originItemUids ?? []) {
    const item = args.index.byUid.get(uid)
    if (item) {
      matched.add(item)
    }
  }
  for (const dispatchId of args.dispatchChain) {
    for (const item of args.index.byDispatch.get(dispatchId) ?? []) {
      matched.add(item)
    }
  }
  if (args.automationId) {
    for (const item of args.index.byAutomation.get(args.automationId) ?? []) {
      matched.add(item)
    }
  }
  const { numbers, repo } = worktreePrRefs(args.summary, args.merge)
  for (const number of numbers) {
    for (const candidate of args.index.byPrNumber.get(number) ?? []) {
      if (!repo || !candidate.repo || candidate.repo === repo) {
        matched.add(candidate.item)
      }
    }
  }
  const blockers: WorkspaceCleanupBlocker[] = []
  for (const item of matched) {
    if (item.status === 'needs_you') {
      blockers.push('unanswered-question')
    }
    if (isOpenBotItemStatus(item.status)) {
      blockers.push('open-bot-item')
    }
    if (item.hasOwedMail) {
      blockers.push('queued-report')
    }
  }
  return blockers
}
