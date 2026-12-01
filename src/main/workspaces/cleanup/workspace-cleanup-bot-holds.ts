import {
  botItemPrRefOfUrl,
  isOpenBotItemStatus,
  parseBotItemPrRef
} from '../../../shared/bots/bot-items'
import { usageLimitStopOf } from '../../../shared/bots/bot-usage-limit-stop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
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
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

type ParsedPrRef = { repo: string | null; number: number }

export type BotItemHoldIndex = {
  byUid: Map<string, BotItemCleanupRef>
  byDispatch: Map<string, BotItemCleanupRef[]>
  byPrNumber: Map<number, { item: BotItemCleanupRef; repo: string | null }[]>
  byAutomation: Map<string, BotItemCleanupRef[]>
  fileLinks: { item: BotItemCleanupRef; path: string }[]
}

function isAbsolutePathLike(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[/\\]/.test(value)
}

/** Cross-platform & WSL-aware containment check; rejects relative paths and folds macOS APFS case. */
export function isFilePathInsideWorktree(filePath: string, worktreePath: string): boolean {
  if (
    !filePath ||
    !worktreePath ||
    !isAbsolutePathLike(filePath) ||
    !isAbsolutePathLike(worktreePath)
  ) {
    return false
  }
  const worktreeWsl = parseWslUncPath(worktreePath)
  if (worktreeWsl) {
    const fileWsl = parseWslUncPath(filePath)
    if (fileWsl) {
      return (
        fileWsl.distro.toLowerCase() === worktreeWsl.distro.toLowerCase() &&
        isPathInsideOrEqual(worktreeWsl.linuxPath, fileWsl.linuxPath)
      )
    }
    return filePath.startsWith('/') && isPathInsideOrEqual(worktreeWsl.linuxPath, filePath)
  }
  if (parseWslUncPath(filePath)) {
    return false
  }
  if (process.platform === 'darwin') {
    return isPathInsideOrEqual(worktreePath.toLowerCase(), filePath.toLowerCase())
  }
  return isPathInsideOrEqual(worktreePath, filePath)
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

/** Builds an O(items) lookup index once per cleanup evaluation so candidate hold checks are O(1). */
export function buildBotItemHoldIndex(
  openBotItems: readonly BotItemCleanupRef[]
): BotItemHoldIndex {
  const index: BotItemHoldIndex = {
    byUid: new Map(),
    byDispatch: new Map(),
    byPrNumber: new Map(),
    byAutomation: new Map(),
    fileLinks: []
  }
  for (const item of openBotItems) {
    index.byUid.set(item.uid, item)
    for (const link of item.links) {
      if (link.kind === 'dispatch') {
        addMapList(index.byDispatch, link.ref, item)
      } else if (link.kind === 'automation') {
        addMapList(index.byAutomation, link.ref, item)
      } else if (link.kind === 'file') {
        index.fileLinks.push({ item, path: link.ref })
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

export function hasOpenPRHold(
  summary: RuntimeWorktreePsSummary,
  merge: WorkspaceCleanupMergeEvidence | undefined
): boolean {
  if (merge?.openReview) {
    return true
  }
  // GitLab MR state is not verified against its target branch, so any linked GitLab MR stays held.
  if (summary.linkedGitLabMR) {
    return true
  }
  const settledReview =
    merge?.mergedReview?.containsHead === true || merge?.closedReview?.containsHead === true
  return Boolean(
    !settledReview &&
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
  const matched = new Set<BotItemCleanupRef>()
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
  for (const entry of args.index.fileLinks) {
    if (!matched.has(entry.item) && isFilePathInsideWorktree(entry.path, args.summary.path)) {
      matched.add(entry.item)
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
