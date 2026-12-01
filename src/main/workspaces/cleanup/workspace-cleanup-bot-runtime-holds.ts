import { usageLimitStopOf } from '../../../shared/bots/bot-usage-limit-stop'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkerCreatedWorktree } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { collectBotItemHoldBlockers, type BotItemHoldIndex } from './workspace-cleanup-bot-holds'
import { expandOrchestrationDispatchChain } from './workspace-cleanup-bot-orchestration-reports'
import type { OrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'
import type { DedicatedBotClassification } from './workspace-cleanup-bot-provenance'

const MAX_LINEAGE_DEPTH = 32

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

/** Checks both in-memory status summary and persisted journal usage-limit wait; fails closed if chat host cannot install. */
export async function hasUsageLimitWaitForWorktree(args: {
  runtime?: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
  summary: RuntimeWorktreePsSummary
  dispatchSessions: ReadonlySet<string> | undefined
  now: number
}): Promise<boolean> {
  let host = getStructuredAgentSessionHost()
  if (!host) {
    if (typeof args.runtime?.ensureStructuredAgentSessionHost === 'function') {
      try {
        await args.runtime.ensureStructuredAgentSessionHost()
        host = getStructuredAgentSessionHost()
      } catch {
        return true
      }
    }
    if (!host) {
      return true
    }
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

/** Builds a pre-indexed released bot worker map for coordinator-branch merge proof without global worker-history scans. */
export function buildReleasedBotWorkersMap(
  orchestration: OrchestrationBotCleanupSnapshot,
  classifiedById: ReadonlyMap<string, DedicatedBotClassification>
): ReadonlyMap<string, WorkerCreatedWorktree> {
  const released = new Map<string, WorkerCreatedWorktree>()
  if (orchestration.readFailed) {
    return released
  }
  for (const [worktreeId, workerStartedAt] of orchestration.workerCreatedAt) {
    if (
      classifiedById.get(worktreeId)?.isBotWorker &&
      orchestration.workerReleased.has(worktreeId) &&
      !orchestration.workerHeld.has(worktreeId)
    ) {
      released.set(worktreeId, { workerStartedAt, released: true })
    }
  }
  return released
}

/** Collects non-PR bot safety holds (cross-host, unreadable DBs, recurring targets, unanswered questions, queued reports, open bot items). */
export function collectNonPRBotBlockers(args: {
  summary: RuntimeWorktreePsSummary
  classified: DedicatedBotClassification
  merge: WorkspaceCleanupMergeEvidence | undefined
  orchestration: OrchestrationBotCleanupSnapshot
  botItemsReadFailed: boolean
  recurringTargetWorktreeIds: ReadonlySet<string>
  botItemIndex: BotItemHoldIndex
}): WorkspaceCleanupBlocker[] {
  const { summary, classified, merge, orchestration } = args
  const blockers: WorkspaceCleanupBlocker[] = []
  if (classified.crossHost) {
    blockers.push('unverified-cross-host-ownership')
  }
  if (orchestration.readFailed || args.botItemsReadFailed) {
    blockers.push('open-bot-item')
  }
  if (args.recurringTargetWorktreeIds.has(summary.worktreeId)) {
    blockers.push('recurring-automation-target')
  }
  const dispatchIds = orchestration.dispatchesByWorktree.get(summary.worktreeId) ?? new Set()
  const dispatchChain = expandOrchestrationDispatchChain(
    dispatchIds,
    orchestration.followUpParents,
    MAX_LINEAGE_DEPTH
  )
  for (const id of dispatchChain) {
    if (orchestration.pendingQuestionDispatches.has(id)) {
      blockers.push('unanswered-question')
    }
    if (orchestration.queuedReportDispatches.has(id)) {
      blockers.push('queued-report')
    }
  }
  blockers.push(
    ...collectBotItemHoldBlockers({
      index: args.botItemIndex,
      originItemUids: orchestration.itemUidsByWorktree.get(summary.worktreeId),
      dispatchChain,
      summary,
      merge,
      automationId: classified.automationId
    })
  )
  return blockers
}
