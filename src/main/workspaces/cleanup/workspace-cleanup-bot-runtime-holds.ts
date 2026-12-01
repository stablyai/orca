import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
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
import type { WorkerCreatedWorktree } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { collectBotItemHoldBlockers, type BotItemHoldIndex } from './workspace-cleanup-bot-holds'
import { expandOrchestrationDispatchChain } from './workspace-cleanup-bot-orchestration-reports'
import type { OrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'
import {
  readLocalWorktreeMeta,
  type DedicatedBotClassification
} from './workspace-cleanup-bot-provenance'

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

/** Checks both published status and cold saved journals across current and prior worktree IDs; fails closed when chat host is absent. */
export async function hasUsageLimitWaitForWorktree(args: {
  summary: RuntimeWorktreePsSummary
  dispatchSessions: ReadonlySet<string> | undefined
  signal?: AbortSignal
}): Promise<boolean> {
  if (args.signal?.aborted) {
    return true
  }
  const host = getStructuredAgentSessionHost()
  // Never promote/install the persistent chat host from cleanup (avoids background timers & shutdown races); fail closed until installed.
  if (!host) {
    return true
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
    const wslDistro = parseWslUncPath(args.summary.path)?.distro ?? null
    const lookupIds = new Set<string>([
      args.summary.worktreeId,
      ...(args.summary.priorWorktreeIds ?? [])
    ])
    for (const workspaceId of lookupIds) {
      const listed = store.listWorkspaceSessions({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro,
        workspaceId,
        workspaceKind: 'git-worktree'
      })
      if (listed.hasUnreadable) {
        return true
      }
      for (const id of listed.sessionIds) {
        sessionIds.add(id)
      }
    }
  }
  const readCold = host.usageLimitContinue?.readColdState ?? host.readUsageLimitContinue
  for (const sessionId of sessionIds) {
    if (args.signal?.aborted) {
      return true
    }
    const summary = host.readStatusSummary?.(sessionId)
    // Honor the full recovery scheduled state (including awaiting-room holds suppressed in UI summaries).
    if (summary?.usageLimitContinue?.state === 'scheduled') {
      return true
    }
    if (summary?.usageLimitContinue === undefined && readCold) {
      try {
        const persisted = await readCold(sessionId)
        if (args.signal?.aborted) {
          return true
        }
        if (persisted?.state === 'scheduled') {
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
  // Retained, active, or paused bot workers block every cleanup rule (including general merged rules).
  if (orchestration.workerHeld.has(summary.worktreeId)) {
    blockers.push('live-agent')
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

/** Loads automation runs strictly for referenced local bot automations, avoiding full history scans on worker-only targets. */
export function loadBotAutomationRunsForWorktrees(
  store: RuntimeStore,
  scopedWorktreeIds: ReadonlySet<string>,
  automationsById: ReadonlyMap<string, Automation>
): Map<string, AutomationRun> {
  const neededAutomationIds = new Set<string>()
  for (const worktreeId of scopedWorktreeIds) {
    const provenance = readLocalWorktreeMeta(store, worktreeId)?.automationProvenance
    if (
      provenance?.kind === 'created-by-automation' &&
      provenance.origin !== 'client' &&
      provenance.executionTargetType === 'local' &&
      provenance.executionTargetId === 'local' &&
      automationsById.get(provenance.automationId)?.bot !== undefined
    ) {
      neededAutomationIds.add(provenance.automationId)
    }
  }
  const automationRunsById = new Map<string, AutomationRun>()
  if (neededAutomationIds.size === 0) {
    return automationRunsById
  }
  if (typeof store.listAutomationRunsByAutomation === 'function') {
    for (const runs of store.listAutomationRunsByAutomation([...neededAutomationIds]).values()) {
      for (const run of runs) {
        automationRunsById.set(run.id, run)
      }
    }
  } else if (typeof store.listAutomationRuns === 'function') {
    for (const automationId of neededAutomationIds) {
      for (const run of store.listAutomationRuns(automationId)) {
        automationRunsById.set(run.id, run)
      }
    }
  }
  return automationRunsById
}
