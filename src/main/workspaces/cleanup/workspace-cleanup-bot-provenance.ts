import type { Automation } from '../../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { readWorkspaceReviewPREntry } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { ResolvedWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  HOST_PR_CACHE_FRESHNESS_TTL_MS,
  readVerifiedClosedPRAt
} from '../../github/pull-requests/refresh/host-pr-cache-recording'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'

const MAX_LINEAGE_DEPTH = 32
const BOT_PR_BACKFILL_BATCH_LIMIT = 16
const HANDOVER_SOURCES = new Set(['bot-hand-over', 'manual-action'])
const botPRBackfillCursorByStore = new WeakMap<RuntimeStore, string>()

export type DedicatedBotClassification = {
  isBotWorkspace: boolean
  isBotWorker: boolean
  dedicatedBotAutomationFinished: boolean
  dedicatedBotAutomationActive: boolean
  crossHost: boolean
  automationId?: string
}

export const NOT_BOT_CLASSIFICATION: DedicatedBotClassification = {
  isBotWorkspace: false,
  isBotWorker: false,
  dedicatedBotAutomationFinished: false,
  dedicatedBotAutomationActive: false,
  crossHost: false
}

/** Reads metadata strictly for this local host so another host's same-path checkout cannot leak provenance. */
export function readLocalWorktreeMeta(
  store: RuntimeStore,
  worktreeId: string
): WorktreeMeta | undefined {
  return typeof store.getWorktreeMetaForHost === 'function'
    ? store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    : store.getWorktreeMeta(worktreeId)
}

function isHandedOverOrManuallyPlaced(
  summary: RuntimeWorktreePsSummary,
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage | undefined>>
): boolean {
  if (summary.crossStoreParent && HANDOVER_SOURCES.has(summary.crossStoreParent.capture.source)) {
    return true
  }
  const seen = new Set<string>()
  let key: string | null = worktreeWorkspaceKey(summary.worktreeId)
  while (key && !seen.has(key) && seen.size < MAX_LINEAGE_DEPTH) {
    seen.add(key)
    const edge = workspaceLineageByChildKey[key]
    if (!edge) {
      break
    }
    if (edge.capture && HANDOVER_SOURCES.has(edge.capture.source)) {
      return true
    }
    key = edge.parentWorkspaceKey ?? null
  }
  return false
}

/** Exact match for the blockers `withHostBlockers` emits (never idle shells or `done` agent PTYs). */
export function hasLiveHostWorkspaceBlocker(
  summary: RuntimeWorktreePsSummary,
  dirtyEditors: ReadonlySet<string>,
  liveAgentStates: ReadonlySet<string>,
  identityKey: string
): boolean {
  return (
    summary.isActive ||
    summary.unverifiableTerminalCount !== 0 ||
    summary.agents.some((agent) => liveAgentStates.has(agent.state)) ||
    dirtyEditors.has(identityKey)
  )
}

export function selectBotCleanupGitTargetIds(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  rulesFor: (repoId: string) => { botWorkspaces: { enabled: boolean } }
  dirtyEditors: ReadonlySet<string>
  liveAgentStates: ReadonlySet<string>
  identityKeyOf: (worktreeId: string) => string
  localFolderKeyOf: (summary: RuntimeWorktreePsSummary) => string | null
  siblingsOf: (summary: RuntimeWorktreePsSummary) => readonly string[]
  needsGitScanForBot: (
    summary: RuntimeWorktreePsSummary,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => boolean
}): Set<string> {
  const ids = new Set<string>()
  for (const summary of args.summaries) {
    if (
      args.rulesFor(summary.repoId).botWorkspaces.enabled &&
      !hasLiveHostWorkspaceBlocker(
        summary,
        args.dirtyEditors,
        args.liveAgentStates,
        args.identityKeyOf(summary.worktreeId)
      ) &&
      args.needsGitScanForBot(summary, args.localFolderKeyOf(summary), args.siblingsOf(summary))
    ) {
      ids.add(summary.worktreeId)
    }
  }
  return ids
}

/** Most recent closed-PR verification timestamp (persisted or in-memory), plus terminal merged flag. */
export function readClosedPRCacheVerifiedAt(
  summary: RuntimeWorktreePsSummary,
  repo: Repo | undefined,
  store: RuntimeStore
): { isClosed: boolean; isMerged: boolean; verifiedAt: number } {
  const prCache = store.getGitHubCache?.()?.pr ?? {}
  const entry = readWorkspaceReviewPREntry(
    {
      branch: summary.branch,
      linkedPR: summary.linkedPR?.number ?? null,
      suppressedGitHubPR: readLocalWorktreeMeta(store, summary.worktreeId)?.suppressedGitHubPR
    },
    repo,
    prCache
  )
  const pr = entry?.data
  const isMerged = pr?.state === 'merged' || summary.linkedPR?.state === 'merged'
  if (pr?.state !== 'closed' && summary.linkedPR?.state !== 'closed') {
    return { isClosed: false, isMerged, verifiedAt: entry?.fetchedAt ?? 0 }
  }
  const number = pr?.number ?? summary.linkedPR?.number
  const inMemory =
    repo && number !== undefined ? readVerifiedClosedPRAt(repo, summary.branch, number) : undefined
  const verifiedAt = Math.max(entry?.fetchedAt ?? 0, inMemory ?? 0)
  return { isClosed: true, isMerged, verifiedAt }
}

export function isClosedPRCacheStaleNow(
  summary: RuntimeWorktreePsSummary,
  repo: Repo | undefined,
  store: RuntimeStore
): boolean {
  const { isClosed, verifiedAt } = readClosedPRCacheVerifiedAt(summary, repo, store)
  return isClosed && Date.now() - verifiedAt > HOST_PR_CACHE_FRESHNESS_TTL_MS
}

/** True when a worktree (or an ancestor) had lineage before an async scan and lost or changed it (e.g., Unnest). */
export function wasUnnestedDuringScan(
  worktreeId: string,
  preScanLineage: Readonly<Record<string, WorkspaceLineage | undefined>> | undefined,
  liveLineage: Readonly<Record<string, WorkspaceLineage | undefined>>
): boolean {
  if (!preScanLineage) {
    return false
  }
  const seen = new Set<string>()
  let key: string | null = worktreeWorkspaceKey(worktreeId)
  while (key && !seen.has(key) && seen.size < MAX_LINEAGE_DEPTH) {
    seen.add(key)
    const before = preScanLineage[key]
    if (!before) {
      break
    }
    const after = liveLineage[key]
    if (!after || after.parentWorkspaceKey !== before.parentWorkspaceKey) {
      return true
    }
    key = before.parentWorkspaceKey ?? null
  }
  return false
}

/** Classifies whether a worktree is still bot-owned AND was created by a dedicated bot worker or bot automation. */
export function classifyDedicatedBotWorktree(args: {
  summary: RuntimeWorktreePsSummary
  store: RuntimeStore
  orchestration: OrchestrationBotCleanupSnapshot
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage | undefined>>
  automationsById: ReadonlyMap<string, Automation>
  automationRunsById: ReadonlyMap<string, AutomationRun>
}): DedicatedBotClassification {
  const {
    summary,
    store,
    orchestration,
    workspaceLineageByChildKey,
    automationsById,
    automationRunsById
  } = args
  // Both current bot placement (`summary.bot`) and creation provenance are required: unnesting retires auto-cleanup,
  // and handing a human worktree to a bot fails creation provenance + handover exclusion.
  if (
    !summary.bot ||
    summary.isMainWorktree ||
    summary.botHome ||
    summary.workspaceKind === 'folder-workspace' ||
    isHandedOverOrManuallyPlaced(summary, workspaceLineageByChildKey)
  ) {
    return NOT_BOT_CLASSIFICATION
  }
  const provenance = readLocalWorktreeMeta(store, summary.worktreeId)?.automationProvenance
  const crossHost = Boolean(
    summary.crossStoreParent ||
    orchestration.crossHostWorkerWorktrees.has(summary.worktreeId) ||
    provenance?.origin === 'client' ||
    (provenance?.kind === 'created-by-automation' &&
      (provenance.executionTargetType !== 'local' || provenance.executionTargetId !== 'local'))
  )
  if (provenance?.kind === 'created-by-automation') {
    if (provenance.origin === 'client' || crossHost) {
      return {
        ...NOT_BOT_CLASSIFICATION,
        isBotWorkspace: true,
        crossHost: true,
        automationId: provenance.automationId
      }
    }
    const automation = automationsById.get(provenance.automationId)
    if (automation?.bot !== undefined) {
      const run = automationRunsById.get(provenance.automationRunId)
      const finished = Boolean(run && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId)
      return {
        isBotWorkspace: true,
        isBotWorker: false,
        dedicatedBotAutomationFinished: finished,
        dedicatedBotAutomationActive: !finished,
        crossHost: false,
        automationId: provenance.automationId
      }
    }
  }
  const startedAt = orchestration.workerCreatedAt.get(summary.worktreeId)
  const isDedicatedCreation =
    startedAt !== undefined &&
    summary.createdAt !== undefined &&
    summary.createdAt < startedAt + 1000
  const createdByLocalBotWorker =
    isDedicatedCreation && orchestration.localBotStarterWorktrees.has(summary.worktreeId)
  const createdByRemoteBotWorker =
    crossHost && orchestration.crossHostWorkerWorktrees.has(summary.worktreeId)
  const botOwnedWorker = createdByLocalBotWorker || createdByRemoteBotWorker
  return {
    ...NOT_BOT_CLASSIFICATION,
    isBotWorkspace: botOwnedWorker,
    isBotWorker: botOwnedWorker,
    crossHost
  }
}

/** Selects up to 16 unheld non-merged bot PR worktrees using a per-store rotating cursor so large fleets never starve. */
export function selectBotPRBackfillIds(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  policies: ReadonlyMap<string, ResolvedWorkspaceCleanupPolicy>
  repos: ReadonlyMap<string, Repo>
  store: RuntimeStore
  isEligibleForPRBackfill: (
    summary: RuntimeWorktreePsSummary,
    localFolderKey: string | null,
    folderSiblings: readonly string[]
  ) => boolean
  localFolderKeyOf: (summary: RuntimeWorktreePsSummary) => string | null
  siblingsOf: (summary: RuntimeWorktreePsSummary) => readonly string[]
  /** False during targeted single-worktree/folder removal rechecks so they never disturb the fleet cursor. */
  advanceCursor?: boolean
}): string[] {
  const now = Date.now()
  const eligible: string[] = []
  for (const summary of args.summaries) {
    const rules = args.policies.get(summary.repoId)!.rules
    if (
      !rules.botWorkspaces.enabled ||
      summary.isMainWorktree ||
      summary.isPinned ||
      !summary.linkedPR ||
      !args.isEligibleForPRBackfill(
        summary,
        args.localFolderKeyOf(summary),
        args.siblingsOf(summary)
      )
    ) {
      continue
    }
    const { isClosed, isMerged, verifiedAt } = readClosedPRCacheVerifiedAt(
      summary,
      args.repos.get(summary.repoId),
      args.store
    )
    // Skip final merged PRs and freshly-verified closed PRs so batch slots go only to PRs needing refresh.
    if (isMerged || (isClosed && now - verifiedAt <= HOST_PR_CACHE_FRESHNESS_TTL_MS)) {
      continue
    }
    eligible.push(summary.worktreeId)
  }
  if (eligible.length === 0) {
    return []
  }
  eligible.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const advanceCursor = args.advanceCursor !== false
  const cursor = advanceCursor ? botPRBackfillCursorByStore.get(args.store) : undefined
  const nextIdx = cursor === undefined ? 0 : eligible.findIndex((id) => id > cursor)
  const start = nextIdx === -1 ? 0 : nextIdx
  const limit = Math.min(BOT_PR_BACKFILL_BATCH_LIMIT, eligible.length)
  const selected = Array.from({ length: limit }, (_, i) => eligible[(start + i) % eligible.length]!)
  if (advanceCursor) {
    botPRBackfillCursorByStore.set(args.store, selected.at(-1)!)
  }
  return selected
}
