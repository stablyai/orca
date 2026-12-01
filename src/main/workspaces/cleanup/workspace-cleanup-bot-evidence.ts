import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getWorkspaceCleanupBotWorkspaceReasons } from '../../../shared/workspace-cleanup/workspace-cleanup-bot-qualification'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupMergeEvidence,
  WorkspaceCleanupReason
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { ResolvedWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  buildRecurringAutomationTargetSet,
  collectBotItemHoldBlockers,
  hasOpenPRHold,
  hasUsageLimitWaitForWorktree
} from './workspace-cleanup-bot-holds'
import { readOrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'

const MAX_FOLLOW_UP_DEPTH = 32

export type WorkspaceCleanupBotIndex = {
  /** Fast pre-Git check: worktrees that belong to dedicated bot workflows. */
  isBotCandidate: (summary: RuntimeWorktreePsSummary) => boolean
  /** Full per-worktree bot qualification and safety-hold evidence, resolved after Git/PR evidence. */
  evaluate: (
    summary: RuntimeWorktreePsSummary,
    merge: WorkspaceCleanupMergeEvidence | undefined,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => {
    isBotWorkspace: boolean
    reasons: WorkspaceCleanupReason[]
    blockers: WorkspaceCleanupBlocker[]
  }
}

export function selectBotPRBackfillIds(
  summaries: readonly RuntimeWorktreePsSummary[],
  policies: ReadonlyMap<string, ResolvedWorkspaceCleanupPolicy>,
  botIndex: WorkspaceCleanupBotIndex
): string[] {
  return summaries
    .filter((summary) => {
      const rules = policies.get(summary.repoId)!.rules
      return (
        rules.botWorkspaces.enabled &&
        !summary.isMainWorktree &&
        !summary.isPinned &&
        botIndex.isBotCandidate(summary)
      )
    })
    .map((summary) => summary.worktreeId)
}

/** Collects bot worktree provenance and safety holds once per cleanup evaluation/recheck. */
export async function collectWorkspaceCleanupBotIndex(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  now: number
  loadBotItems: boolean
}): Promise<WorkspaceCleanupBotIndex> {
  const { store, runtime, summaries, now, loadBotItems } = args
  const bots = store.getBots?.() ?? []
  const workspaceLineageByChildKey = store.getAllWorkspaceLineage?.() ?? {}
  const automationsById = new Map((store.listAutomations?.() ?? []).map((a) => [a.id, a]))
  const automationRunsById = new Map((store.listAutomationRuns?.() ?? []).map((r) => [r.id, r]))
  const recurringTargetWorktreeIds = buildRecurringAutomationTargetSet(store)
  const orchestration = readOrchestrationBotCleanupSnapshot(
    runtime.getExistingOrchestrationDb?.() ?? null,
    bots
  )

  const getAutomationProvenance = (summary: RuntimeWorktreePsSummary) =>
    store.getWorktreeMeta(summary.worktreeId)?.automationProvenance

  const isHandedOverToBot = (summary: RuntimeWorktreePsSummary): boolean =>
    workspaceLineageByChildKey[worktreeWorkspaceKey(summary.worktreeId)]?.capture?.source ===
      'bot-hand-over' || summary.crossStoreParent?.capture.source === 'bot-hand-over'

  const isDedicatedWorkerCreation = (summary: RuntimeWorktreePsSummary): boolean => {
    const startedAt = orchestration.workerCreatedAt.get(summary.worktreeId)
    return (
      startedAt !== undefined &&
      summary.createdAt !== undefined &&
      summary.createdAt < startedAt + 1000
    )
  }

  const classifyDedicatedBot = (
    summary: RuntimeWorktreePsSummary
  ): {
    isBotWorkspace: boolean
    isBotWorker: boolean
    dedicatedBotAutomationFinished: boolean
    crossHost: boolean
    automationId?: string
  } => {
    if (
      summary.isMainWorktree ||
      summary.botHome ||
      summary.workspaceKind === 'folder-workspace' ||
      isHandedOverToBot(summary)
    ) {
      return {
        isBotWorkspace: false,
        isBotWorker: false,
        dedicatedBotAutomationFinished: false,
        crossHost: false
      }
    }
    const provenance = getAutomationProvenance(summary)
    const crossHost = Boolean(
      summary.crossStoreParent ||
      orchestration.crossHostWorkerWorktrees.has(summary.worktreeId) ||
      provenance?.origin === 'client'
    )
    if (provenance?.kind === 'created-by-automation') {
      if (provenance.origin === 'client') {
        const isBot = Boolean(summary.bot) && !summary.botHome
        return {
          isBotWorkspace: isBot,
          isBotWorker: false,
          dedicatedBotAutomationFinished: false,
          crossHost: true,
          automationId: provenance.automationId
        }
      }
      const automation = automationsById.get(provenance.automationId)
      const isBot = Boolean(
        automation?.bot !== undefined ||
        (summary.bot && !summary.botHome && automation?.workspaceMode === 'new_per_run')
      )
      if (isBot) {
        const run = automationRunsById.get(provenance.automationRunId)
        const finished = Boolean(
          run && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId
        )
        return {
          isBotWorkspace: true,
          isBotWorker: false,
          dedicatedBotAutomationFinished: !crossHost && finished,
          crossHost,
          automationId: provenance.automationId
        }
      }
    }
    const botOwnedWorker =
      isDedicatedWorkerCreation(summary) &&
      (orchestration.localBotStarterWorktrees.has(summary.worktreeId) || Boolean(summary.bot))
    return {
      isBotWorkspace: botOwnedWorker,
      isBotWorker: botOwnedWorker,
      dedicatedBotAutomationFinished: false,
      crossHost
    }
  }

  const anyBotCandidates = summaries.some((summary) => classifyDedicatedBot(summary).isBotWorkspace)
  let botItemsReadFailed = false
  let openBotItems: BotItemCleanupRef[] = []
  if (loadBotItems && anyBotCandidates && runtime.botItems?.openItemCleanupRefs) {
    const refs = await runtime.botItems.openItemCleanupRefs()
    if (refs === null) {
      botItemsReadFailed = true
    } else {
      openBotItems = refs
    }
  }

  const expandDispatchChain = (dispatchIds: ReadonlySet<string>): Set<string> => {
    const expanded = new Set<string>()
    for (const id of dispatchIds) {
      let current: string | undefined = id
      let steps = 0
      while (current && !expanded.has(current) && steps < MAX_FOLLOW_UP_DEPTH) {
        expanded.add(current)
        current = orchestration.followUpParents.get(current)
        steps += 1
      }
    }
    return expanded
  }

  return {
    isBotCandidate: (summary) => classifyDedicatedBot(summary).isBotWorkspace,
    evaluate: (summary, merge, localFolderKey, folderSiblings) => {
      const classified = classifyDedicatedBot(summary)
      const blockers: WorkspaceCleanupBlocker[] = []
      if (recurringTargetWorktreeIds.has(summary.worktreeId)) {
        blockers.push('recurring-automation-target')
      }
      if (!classified.isBotWorkspace || localFolderKey !== null || folderSiblings.length > 0) {
        return { isBotWorkspace: false, reasons: [], blockers }
      }
      if (orchestration.readFailed) {
        blockers.push('git-status-error')
      }
      if (botItemsReadFailed) {
        blockers.push('open-bot-item')
      }
      if (classified.crossHost) {
        blockers.push('unverified-cross-host-ownership')
      }
      if (hasOpenPRHold(summary, merge)) {
        blockers.push('open-pr')
      }
      if (
        hasUsageLimitWaitForWorktree({
          summary,
          dispatchSessions: orchestration.sessionsByWorktree.get(summary.worktreeId),
          now
        })
      ) {
        blockers.push('usage-limit-waiting')
      }
      const worktreeDispatches = orchestration.dispatchesByWorktree.get(summary.worktreeId)
      const dispatchChain = worktreeDispatches
        ? expandDispatchChain(worktreeDispatches)
        : new Set<string>()
      for (const dispatchId of dispatchChain) {
        if (orchestration.pendingQuestionDispatches.has(dispatchId)) {
          blockers.push('unanswered-question')
        }
        if (orchestration.queuedReportDispatches.has(dispatchId)) {
          blockers.push('queued-report')
        }
      }
      blockers.push(
        ...collectBotItemHoldBlockers({
          openBotItems,
          originItemUids: orchestration.itemUidsByWorktree.get(summary.worktreeId),
          dispatchChain,
          summary,
          merge,
          automationId: classified.automationId
        })
      )
      const dedicatedBotWorkerReleased =
        classified.isBotWorker &&
        !orchestration.readFailed &&
        orchestration.workerReleased.has(summary.worktreeId) &&
        !orchestration.workerHeld.has(summary.worktreeId)
      const reasons = getWorkspaceCleanupBotWorkspaceReasons({
        dedicatedBotWorkerReleased,
        dedicatedBotAutomationFinished:
          !orchestration.readFailed && classified.dedicatedBotAutomationFinished,
        merge
      })
      if (classified.crossHost && !reasons.includes('bot-workspace')) {
        reasons.push('bot-workspace')
      }
      return {
        isBotWorkspace: true,
        reasons,
        blockers: [...new Set(blockers)]
      }
    }
  }
}

export function mergeWorkspaceCleanupBotEvidence(
  baseInput: WorkspaceCleanupEvaluationInput,
  bot: ReturnType<WorkspaceCleanupBotIndex['evaluate']>
): WorkspaceCleanupEvaluationInput {
  return {
    ...baseInput,
    isBotWorkspace: bot.isBotWorkspace,
    reasons:
      bot.reasons.length > 0
        ? [...new Set([...baseInput.reasons, ...bot.reasons])]
        : baseInput.reasons,
    blockers:
      bot.blockers.length > 0
        ? [...new Set([...baseInput.blockers, ...bot.blockers])]
        : baseInput.blockers
  }
}
