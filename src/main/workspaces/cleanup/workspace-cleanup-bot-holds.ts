import { resolve, sep } from 'node:path'
import { isOpenBotItemStatus } from '../../../shared/bots/bot-items'
import { usageLimitStopOf } from '../../../shared/bots/bot-usage-limit-stop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  UNCACHED_LINKED_PR_STATE,
  type RuntimeWorktreePsSummary
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

function isPathInsideWorktree(filePath: string, worktreePath: string): boolean {
  if (!filePath || !worktreePath) {
    return false
  }
  const normalizedRoot = resolve(worktreePath)
  const normalizedTarget = resolve(filePath)
  if (process.platform === 'win32') {
    const rootLower = normalizedRoot.toLowerCase()
    const targetLower = normalizedTarget.toLowerCase()
    return targetLower === rootLower || targetLower.startsWith(`${rootLower}${sep}`)
  }
  return (
    normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}${sep}`)
  )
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

function prRefMatchesWorktree(
  ref: string,
  summary: RuntimeWorktreePsSummary,
  merge: WorkspaceCleanupMergeEvidence | undefined
): boolean {
  const prNumbers = new Set<number>()
  if (summary.linkedPR?.number !== undefined) {
    prNumbers.add(summary.linkedPR.number)
  }
  if (merge?.openReview?.number !== undefined) {
    prNumbers.add(merge.openReview.number)
  }
  if (merge?.mergedReview?.number !== undefined) {
    prNumbers.add(merge.mergedReview.number)
  }
  if (merge?.closedReview?.number !== undefined) {
    prNumbers.add(merge.closedReview.number)
  }
  if (summary.linkedPR?.url && ref === summary.linkedPR.url) {
    return true
  }
  const match = ref.match(/\/pull\/(\d+)(?:$|[/?#])/)
  return match !== null && prNumbers.has(Number(match[1]))
}

export function hasUsageLimitWaitForWorktree(args: {
  summary: RuntimeWorktreePsSummary
  dispatchSessions: ReadonlySet<string> | undefined
  now: number
}): boolean {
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
    if (usageLimitStopOf(host.readStatusSummary?.(sessionId), args.now) !== null) {
      return true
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
  const settledReview =
    merge?.mergedReview?.containsHead === true || merge?.closedReview?.containsHead === true
  if (
    !settledReview &&
    summary.linkedPR &&
    (summary.linkedPR.state === 'open' ||
      summary.linkedPR.state === 'draft' ||
      summary.linkedPR.state === UNCACHED_LINKED_PR_STATE)
  ) {
    return true
  }
  return Boolean(summary.linkedGitLabMR && !isWorkspaceCleanupHeadLanded(merge))
}

export function collectBotItemHoldBlockers(args: {
  openBotItems: readonly BotItemCleanupRef[]
  originItemUids: ReadonlySet<string> | undefined
  dispatchChain: ReadonlySet<string>
  summary: RuntimeWorktreePsSummary
  merge: WorkspaceCleanupMergeEvidence | undefined
  automationId: string | undefined
}): WorkspaceCleanupBlocker[] {
  const blockers: WorkspaceCleanupBlocker[] = []
  for (const item of args.openBotItems) {
    const matchesItem =
      Boolean(args.originItemUids?.has(item.uid)) ||
      item.links.some((link) => {
        if (link.kind === 'dispatch') {
          return args.dispatchChain.has(link.ref)
        }
        if (link.kind === 'pr') {
          return prRefMatchesWorktree(link.ref, args.summary, args.merge)
        }
        if (link.kind === 'file') {
          return isPathInsideWorktree(link.ref, args.summary.path)
        }
        if (link.kind === 'automation') {
          return args.automationId !== undefined && link.ref === args.automationId
        }
        return false
      })
    if (!matchesItem) {
      continue
    }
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
