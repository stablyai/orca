import type { AutomationRun } from '../../../shared/automations/history/automation-run'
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
import type { WorkerCreatedWorktree } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { buildBotItemHoldIndex, hasOpenPRHold } from './workspace-cleanup-bot-holds'
import { buildBotItemCleanupRefFilter } from './workspace-cleanup-bot-item-filter'
import {
  buildRecurringAutomationTargetSet,
  buildReleasedBotWorkersMap,
  collectNonPRBotBlockers,
  hasUsageLimitWaitForWorktree,
  loadBotAutomationRunsForWorktrees
} from './workspace-cleanup-bot-runtime-holds'
import { readOrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'
import {
  classifyDedicatedBotWorktree,
  isClosedPRCacheStaleNow,
  NOT_BOT_CLASSIFICATION,
  readLocalWorktreeMeta,
  wasUnnestedDuringScan,
  type DedicatedBotClassification
} from './workspace-cleanup-bot-provenance'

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
  /** Pre-indexed released bot workers for coordinator-branch merge proof without global worker-history scans. */
  releasedBotWorkers: () => ReadonlyMap<string, WorkerCreatedWorktree>
  /** Pre-indexed local bot automation runs so downstream Git scans avoid materializing full automation history. */
  automationRuns: () => ReadonlyMap<string, AutomationRun>
  /** Full per-worktree bot qualification and safety-hold evidence, resolved after Git/PR evidence. */
  evaluate: (
    summary: RuntimeWorktreePsSummary,
    merge: WorkspaceCleanupMergeEvidence | undefined,
    localFolderKey: string | null,
    folderSiblings: readonly string[],
    hasHostBlocker?: boolean,
    hasEnabledGeneralRule?: boolean
  ) => Promise<{
    isBotWorkspace: boolean
    reasons: WorkspaceCleanupReason[]
    blockers: WorkspaceCleanupBlocker[]
  }>
}

const EMPTY_BOT_INDEX: WorkspaceCleanupBotIndex = {
  isBotCandidate: () => false,
  isEligibleForPRBackfill: () => false,
  needsGitScanForBot: () => false,
  releasedBotWorkers: () => new Map(),
  automationRuns: () => new Map(),
  evaluate: async () => ({ isBotWorkspace: false, reasons: [], blockers: [] })
}

const FAIL_CLOSED_BOT_CLASSIFICATION: DedicatedBotClassification = {
  ...NOT_BOT_CLASSIFICATION,
  isBotWorkspace: true
}

/** Collects bot worktree provenance and safety holds once per cleanup evaluation/recheck, scoped to bot-placed `summaries`. */
export async function collectWorkspaceCleanupBotIndex(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  repos: ReadonlyMap<string, Repo>
  loadBotItems: boolean
  preScanLineage?: Readonly<Record<string, WorkspaceLineage | undefined>>
  signal?: AbortSignal
}): Promise<WorkspaceCleanupBotIndex> {
  const { store, runtime, summaries, repos, loadBotItems, preScanLineage, signal } = args
  if (signal?.aborted || summaries.length === 0) {
    return EMPTY_BOT_INDEX
  }
  const bots = store.getBots?.() ?? []
  const botHomeFolderKeys = new Set(bots.map((bot) => `folder:${bot.folderWorkspaceId}`))
  const automations = store.listAutomations?.() ?? []
  const hasBotSurface = bots.length > 0 || automations.some((a) => a.bot !== undefined)
  if (!hasBotSurface) {
    return EMPTY_BOT_INDEX
  }
  const workspaceLineageByChildKey = store.getAllWorkspaceLineage?.() ?? {}
  const baselineLineage = preScanLineage ?? { ...workspaceLineageByChildKey }
  // Scope orchestration SQL & automation run lookups strictly to summaries currently placed under a bot.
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
  if (scopedWorktreeIds.size === 0) {
    return EMPTY_BOT_INDEX
  }
  const automationsById = new Map(automations.map((a) => [a.id, a]))
  const automationRunsById = loadBotAutomationRunsForWorktrees(
    store,
    scopedWorktreeIds,
    automationsById
  )
  const recurringTargetWorktreeIds = buildRecurringAutomationTargetSet(store)
  const orchestration = readOrchestrationBotCleanupSnapshot(
    () => runtime.getExistingOrchestrationDb?.() ?? null,
    bots,
    scopedWorktreeIds
  )

  const classifiedById = new Map(
    summaries.map((summary) => {
      if (wasUnnestedDuringScan(summary.worktreeId, preScanLineage, workspaceLineageByChildKey)) {
        return [summary.worktreeId, NOT_BOT_CLASSIFICATION]
      }
      const classified = classifyDedicatedBotWorktree({
        summary,
        store,
        orchestration,
        workspaceLineageByChildKey,
        automationsById,
        automationRunsById
      })
      // When orchestration DB is unreadable, fail closed on bot-placed checkouts so general rules cannot delete them.
      if (
        !classified.isBotWorkspace &&
        orchestration.readFailed &&
        scopedWorktreeIds.has(summary.worktreeId)
      ) {
        return [summary.worktreeId, FAIL_CLOSED_BOT_CLASSIFICATION]
      }
      return [summary.worktreeId, classified]
    })
  )
  const anyBotCandidates = [...classifiedById.values()].some((c) => c.isBotWorkspace)
  let botItemsReadFailed = false
  let openBotItems: BotItemCleanupRef[] = []
  if (loadBotItems && anyBotCandidates && runtime.botItems?.openItemCleanupRefs) {
    const filter = buildBotItemCleanupRefFilter({
      summaries,
      classifiedById,
      orchestration,
      repos,
      store
    })
    const refs = await runtime.botItems.openItemCleanupRefs(filter)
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
  ): WorkspaceCleanupBlocker[] =>
    collectNonPRBotBlockers({
      summary,
      classified,
      merge,
      orchestration,
      botItemsReadFailed,
      recurringTargetWorktreeIds,
      botItemIndex
    })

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
    releasedBotWorkers: () => buildReleasedBotWorkersMap(orchestration, classifiedById),
    automationRuns: () => automationRunsById,
    evaluate: async (
      summary,
      merge,
      localFolderKey,
      folderSiblings,
      hasHostBlocker = false,
      hasEnabledGeneralRule = false
    ) => {
      const classified = classifiedById.get(summary.worktreeId)
      if (!classified?.isBotWorkspace) {
        return { isBotWorkspace: false, reasons: [], blockers: [] }
      }
      const inSharedFolder = isInsideSharedFolder(localFolderKey, folderSiblings)
      const blockers = preGitBlockers(summary, classified, merge)
      // Skip cold session reads for pinned, host-blocked, already-held, or non-qualifying worktrees.
      if (
        !summary.isPinned &&
        !hasHostBlocker &&
        blockers.length === 0 &&
        (hasEnabledGeneralRule || (!inSharedFolder && isWorkSettled(summary, classified))) &&
        (await hasUsageLimitWaitForWorktree({
          summary,
          dispatchSessions: orchestration.sessionsByWorktree.get(summary.worktreeId),
          runtimeStore: store,
          repo: repos.get(summary.repoId),
          signal
        }))
      ) {
        blockers.push('usage-limit-waiting')
      }
      // Recheck live lineage after all async awaits (openItemCleanupRefs / usage-limit reads) to catch mid-await Unnest.
      if (
        wasUnnestedDuringScan(
          summary.worktreeId,
          baselineLineage,
          store.getAllWorkspaceLineage?.() ?? {}
        )
      ) {
        return { isBotWorkspace: false, reasons: [], blockers: [] }
      }
      if (inSharedFolder) {
        return { isBotWorkspace: true, reasons: [], blockers: [...new Set(blockers)] }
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
      return { isBotWorkspace: true, reasons, blockers: [...new Set(blockers)] }
    }
  }
}
