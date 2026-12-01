import type { Repo } from '../../../shared/repository/repo-types'
import { getWorkspaceCleanupBotWorkspaceReasons } from '../../../shared/workspace-cleanup/workspace-cleanup-bot-qualification'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupMergeEvidence,
  WorkspaceCleanupReason
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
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
import { expandOrchestrationDispatchChain } from './workspace-cleanup-bot-orchestration-reports'
import {
  emptyOrchestrationBotCleanupSnapshot,
  readOrchestrationBotCleanupSnapshot
} from './workspace-cleanup-bot-orchestration-snapshot'
import {
  classifyDedicatedBotWorktree,
  isClosedPRCacheStaleNow,
  readLocalWorktreeMeta,
  wasUnnestedDuringScan,
  type DedicatedBotClassification
} from './workspace-cleanup-bot-provenance'

const MAX_LINEAGE_DEPTH = 32

export type WorkspaceCleanupBotIndex = {
  /** Fast pre-Git check: worktrees that belong to dedicated bot workflows. */
  isBotCandidate: (summary: RuntimeWorktreePsSummary) => boolean
  /** True when a bot candidate has no non-PR hold and is eligible for PR backfill progress. */
  isEligibleForPRBackfill: (
    summary: RuntimeWorktreePsSummary,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => boolean
  /** True only when a bot candidate has no cheap non-Git hold (including stale closed PR) or unsettled worker/automation state. */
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

/** Collects bot worktree provenance and safety holds once per cleanup evaluation/recheck, scoped to bot-placed `summaries`. */
export async function collectWorkspaceCleanupBotIndex(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  repos: ReadonlyMap<string, Repo>
  now: number
  loadBotItems: boolean
  preScanLineage?: Readonly<Record<string, WorkspaceLineage | undefined>>
}): Promise<WorkspaceCleanupBotIndex> {
  const { store, runtime, summaries, repos, now, loadBotItems, preScanLineage } = args
  const bots = store.getBots?.() ?? []
  const botHomeFolderKeys = new Set(bots.map((bot) => `folder:${bot.folderWorkspaceId}`))
  const automations = store.listAutomations?.() ?? []
  const hasBotSurface = bots.length > 0 || automations.some((a) => a.bot !== undefined)
  if (!hasBotSurface || summaries.length === 0) {
    return {
      isBotCandidate: () => false,
      isEligibleForPRBackfill: () => false,
      needsGitScanForBot: () => false,
      evaluate: async () => ({ isBotWorkspace: false, reasons: [], blockers: [] })
    }
  }
  const workspaceLineageByChildKey = store.getAllWorkspaceLineage?.() ?? {}
  const automationsById = new Map(automations.map((a) => [a.id, a]))
  const automationRunsById = new Map((store.listAutomationRuns?.() ?? []).map((r) => [r.id, r]))
  const recurringTargetWorktreeIds = buildRecurringAutomationTargetSet(store)
  // Scope orchestration SQL strictly to summaries currently placed under a bot so unused bots never read human worker history.
  const scopedWorktreeIds = new Set(
    summaries
      .filter(
        (s) =>
          Boolean(s.bot) &&
          !s.isMainWorktree &&
          !s.botHome &&
          s.workspaceKind !== 'folder-workspace' &&
          !wasUnnestedDuringScan(s.worktreeId, preScanLineage, workspaceLineageByChildKey)
      )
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
      wasUnnestedDuringScan(summary.worktreeId, preScanLineage, workspaceLineageByChildKey)
        ? {
            isBotWorkspace: false,
            isBotWorker: false,
            dedicatedBotAutomationFinished: false,
            crossHost: false
          }
        : classifyDedicatedBotWorktree({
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

  const isInsideSharedFolder = (
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ): boolean =>
    Boolean(folderSiblings.length > 0 || (localFolderKey && !botHomeFolderKeys.has(localFolderKey)))

  const nonPRBlockers = (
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

  const preGitBlockers = (
    summary: RuntimeWorktreePsSummary,
    classified: DedicatedBotClassification,
    merge: WorkspaceCleanupMergeEvidence | undefined
  ): WorkspaceCleanupBlocker[] => {
    const blockers = nonPRBlockers(summary, classified, merge)
    const closedStale =
      merge === undefined && isClosedPRCacheStaleNow(summary, repos.get(summary.repoId), store)
    if (
      hasOpenPRHold(summary, merge, readLocalWorktreeMeta(store, summary.worktreeId), closedStale)
    ) {
      blockers.push('open-pr')
    }
    return blockers
  }

  const isWorkSettled = (
    summary: RuntimeWorktreePsSummary,
    classified: DedicatedBotClassification
  ) => {
    const workerHeld = orchestration.workerHeld.has(summary.worktreeId)
    const workerReady =
      classified.isBotWorker &&
      !orchestration.readFailed &&
      orchestration.workerReleased.has(summary.worktreeId) &&
      !workerHeld
    const automationReady =
      !orchestration.readFailed && classified.dedicatedBotAutomationFinished && !workerHeld
    return workerReady || automationReady
  }

  return {
    isBotCandidate: (summary) => classifiedById.get(summary.worktreeId)?.isBotWorkspace === true,
    isEligibleForPRBackfill: (summary, localFolderKey, folderSiblings) => {
      const classified = classifiedById.get(summary.worktreeId)
      return Boolean(
        classified?.isBotWorkspace &&
        !isInsideSharedFolder(localFolderKey, folderSiblings) &&
        isWorkSettled(summary, classified) &&
        nonPRBlockers(summary, classified, undefined).length === 0
      )
    },
    needsGitScanForBot: (summary, localFolderKey, folderSiblings) => {
      const classified = classifiedById.get(summary.worktreeId)
      return Boolean(
        classified?.isBotWorkspace &&
        !isInsideSharedFolder(localFolderKey, folderSiblings) &&
        isWorkSettled(summary, classified) &&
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
  repos: ReadonlyMap<string, Repo>
  scannedBotIds: ReadonlySet<string>
  now: number
  preScanLineage: Readonly<Record<string, WorkspaceLineage | undefined>>
}): Promise<WorkspaceCleanupBotIndex | null> {
  if (args.scannedBotIds.size === 0) {
    return null
  }
  return collectWorkspaceCleanupBotIndex({
    store: args.store,
    runtime: args.runtime,
    summaries: args.summaries.filter((s) => args.scannedBotIds.has(s.worktreeId)),
    repos: args.repos,
    now: args.now,
    loadBotItems: true,
    preScanLineage: args.preScanLineage
  })
}
