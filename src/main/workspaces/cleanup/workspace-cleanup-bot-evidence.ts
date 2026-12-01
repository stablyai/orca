import { getWorkspaceCleanupBotWorkspaceReasons } from '../../../shared/workspace-cleanup/workspace-cleanup-bot-qualification'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { ResolvedWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupMergeEvidence,
  WorkspaceCleanupReason
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  buildBotItemHoldIndex,
  buildRecurringAutomationTargetSet,
  collectBotItemHoldBlockers,
  hasOpenPRHold,
  hasUsageLimitWaitForWorktree
} from './workspace-cleanup-bot-holds'
import {
  emptyOrchestrationBotCleanupSnapshot,
  readOrchestrationBotCleanupSnapshot
} from './workspace-cleanup-bot-orchestration-snapshot'
import {
  classifyDedicatedBotWorktree,
  readLocalWorktreeMeta,
  type DedicatedBotClassification
} from './workspace-cleanup-bot-provenance'

const MAX_LINEAGE_DEPTH = 32

export type WorkspaceCleanupBotIndex = {
  /** Fast pre-Git check: worktrees that belong to dedicated bot workflows. */
  isBotCandidate: (summary: RuntimeWorktreePsSummary) => boolean
  /** True only when a bot candidate has no cheap non-Git hold or unsettled worker/automation state. */
  needsGitScanForBot: (
    summary: RuntimeWorktreePsSummary,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => boolean
  /** Full per-worktree bot qualification and safety-hold evidence, resolved after Git/PR evidence. */
  evaluate: (
    summary: RuntimeWorktreePsSummary,
    merge: WorkspaceCleanupMergeEvidence | undefined,
    localFolderKey: string | null,
    folderSiblings: readonly string[],
    hasHostBlocker?: boolean
  ) => Promise<{
    isBotWorkspace: boolean
    reasons: WorkspaceCleanupReason[]
    blockers: WorkspaceCleanupBlocker[]
  }>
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

/** Collects bot worktree provenance and safety holds once per cleanup evaluation/recheck, scoped to `summaries`. */
export async function collectWorkspaceCleanupBotIndex(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  now: number
  loadBotItems: boolean
}): Promise<WorkspaceCleanupBotIndex> {
  const { store, runtime, summaries, now, loadBotItems } = args
  const bots = store.getBots?.() ?? []
  const botHomeFolderKeys = new Set(bots.map((bot) => `folder:${bot.folderWorkspaceId}`))
  const automations = store.listAutomations?.() ?? []
  const hasBotSurface = bots.length > 0 || automations.some((a) => a.bot !== undefined)
  if (!hasBotSurface || summaries.length === 0) {
    return {
      isBotCandidate: () => false,
      needsGitScanForBot: () => false,
      evaluate: async () => ({ isBotWorkspace: false, reasons: [], blockers: [] })
    }
  }
  const workspaceLineageByChildKey = store.getAllWorkspaceLineage?.() ?? {}
  const automationsById = new Map(automations.map((a) => [a.id, a]))
  const automationRunsById = new Map((store.listAutomationRuns?.() ?? []).map((r) => [r.id, r]))
  const recurringTargetWorktreeIds = buildRecurringAutomationTargetSet(store)
  const scopedWorktreeIds = new Set(
    summaries
      .filter((s) => !s.isMainWorktree && !s.botHome && s.workspaceKind !== 'folder-workspace')
      .map((s) => s.worktreeId)
  )
  const orchestration =
    scopedWorktreeIds.size > 0
      ? readOrchestrationBotCleanupSnapshot(
          () => runtime.getExistingOrchestrationDb?.() ?? null,
          bots,
          scopedWorktreeIds
        )
      : emptyOrchestrationBotCleanupSnapshot(false)

  const classifiedById = new Map(
    summaries.map((summary) => [
      summary.worktreeId,
      classifyDedicatedBotWorktree({
        summary,
        store,
        orchestration,
        workspaceLineageByChildKey,
        automationsById,
        automationRunsById
      })
    ])
  )
  const anyBotCandidates = [...classifiedById.values()].some((c) => c.isBotWorkspace)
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
  const botItemIndex = buildBotItemHoldIndex(openBotItems, summaries)

  const expandDispatchChain = (dispatchIds: ReadonlySet<string>): Set<string> => {
    const chain = new Set<string>(dispatchIds)
    for (const id of dispatchIds) {
      let current = orchestration.followUpParents.get(id)
      let depth = 0
      while (current && !chain.has(current) && depth < MAX_LINEAGE_DEPTH) {
        chain.add(current)
        current = orchestration.followUpParents.get(current)
        depth += 1
      }
    }
    return chain
  }

  const isInsideSharedFolder = (
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ): boolean =>
    Boolean(folderSiblings.length > 0 || (localFolderKey && !botHomeFolderKeys.has(localFolderKey)))

  const preGitBlockers = (
    summary: RuntimeWorktreePsSummary,
    classified: DedicatedBotClassification,
    merge: WorkspaceCleanupMergeEvidence | undefined
  ): WorkspaceCleanupBlocker[] => {
    const blockers: WorkspaceCleanupBlocker[] = []
    if (classified.crossHost) {
      blockers.push('unverified-cross-host-ownership')
    }
    if (orchestration.readFailed || botItemsReadFailed) {
      blockers.push('open-bot-item')
    }
    if (recurringTargetWorktreeIds.has(summary.worktreeId)) {
      blockers.push('recurring-automation-target')
    }
    if (hasOpenPRHold(summary, merge, readLocalWorktreeMeta(store, summary.worktreeId))) {
      blockers.push('open-pr')
    }
    const dispatchIds = orchestration.dispatchesByWorktree.get(summary.worktreeId) ?? new Set()
    const dispatchChain = expandDispatchChain(dispatchIds)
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
        index: botItemIndex,
        originItemUids: orchestration.itemUidsByWorktree.get(summary.worktreeId),
        dispatchChain,
        summary,
        merge,
        automationId: classified.automationId
      })
    )
    return blockers
  }

  return {
    isBotCandidate: (summary) => classifiedById.get(summary.worktreeId)?.isBotWorkspace === true,
    needsGitScanForBot: (summary, localFolderKey, folderSiblings) => {
      const classified = classifiedById.get(summary.worktreeId)
      if (!classified?.isBotWorkspace || isInsideSharedFolder(localFolderKey, folderSiblings)) {
        return false
      }
      const workerHeld = orchestration.workerHeld.has(summary.worktreeId)
      const workerReady =
        classified.isBotWorker &&
        !orchestration.readFailed &&
        orchestration.workerReleased.has(summary.worktreeId) &&
        !workerHeld
      const automationReady =
        !orchestration.readFailed && classified.dedicatedBotAutomationFinished && !workerHeld
      return (
        (workerReady || automationReady) &&
        preGitBlockers(summary, classified, undefined).length === 0
      )
    },
    evaluate: async (summary, merge, localFolderKey, folderSiblings, hasHostBlocker = false) => {
      const classified = classifiedById.get(summary.worktreeId)
      if (!classified?.isBotWorkspace || isInsideSharedFolder(localFolderKey, folderSiblings)) {
        return { isBotWorkspace: false, reasons: [], blockers: [] }
      }
      const blockers = preGitBlockers(summary, classified, merge)
      if (
        await hasUsageLimitWaitForWorktree({
          summary,
          dispatchSessions: orchestration.sessionsByWorktree.get(summary.worktreeId),
          now
        })
      ) {
        blockers.push('usage-limit-waiting')
      }
      const workerHeld = orchestration.workerHeld.has(summary.worktreeId)
      const dedicatedBotWorkerReleased =
        classified.isBotWorker &&
        !orchestration.readFailed &&
        orchestration.workerReleased.has(summary.worktreeId) &&
        !workerHeld
      const dedicatedBotAutomationFinished =
        !orchestration.readFailed && classified.dedicatedBotAutomationFinished && !workerHeld
      const reasons = getWorkspaceCleanupBotWorkspaceReasons({
        dedicatedBotWorkerReleased,
        dedicatedBotAutomationFinished,
        merge
      })
      if (
        (classified.crossHost ||
          ((dedicatedBotWorkerReleased || dedicatedBotAutomationFinished) &&
            (blockers.length > 0 || (merge === undefined && hasHostBlocker)))) &&
        !reasons.includes('bot-workspace')
      ) {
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

export async function recheckScannedBotCleanupIndex(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  scannedBotIds: ReadonlySet<string>
  now: number
}): Promise<WorkspaceCleanupBotIndex | null> {
  if (args.scannedBotIds.size === 0) {
    return null
  }
  return collectWorkspaceCleanupBotIndex({
    store: args.store,
    runtime: args.runtime,
    summaries: args.summaries.filter((s) => args.scannedBotIds.has(s.worktreeId)),
    now: args.now,
    loadBotItems: true
  })
}

export function mergeWorkspaceCleanupBotEvidence(
  baseInput: WorkspaceCleanupEvaluationInput,
  bot: Awaited<ReturnType<WorkspaceCleanupBotIndex['evaluate']>>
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
