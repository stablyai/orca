// Host-level workspace filtering, Git-scan gating, and local editor/activity blockers for cleanup.
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import { summaryHostId } from './workspace-cleanup-folder-membership'
import { listClientUnsavedEditorWorktreeIds } from './workspace-cleanup-client-unsaved-editors'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  getPersistedWorkspaceCleanupActivityAt,
  type WorkspaceCleanupBlocker
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  hasEnabledWorkspaceCleanupRule,
  type ResolvedWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluation,
  type WorkspaceCleanupEvaluationInput
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  HOST_PR_BACKFILL_MAX_PER_RUN,
  eligibleHostPRBackfillTarget,
  hostPRBackfillSortAt,
  isHostPRBackfillEntryFreshOrFinal,
  linkedPRAttemptKey,
  takeBoundedUnblockedBackfillTargets,
  type HostPRBackfillWorktree
} from '../../github/pull-requests/refresh/host-pr-cache-read'
import { hostPRCacheKey } from '../../github/pull-requests/refresh/host-pr-cache-recording'
import {
  readWorkspaceCleanupPRBackfillState,
  readWorkspaceCleanupPRVerifiedAt
} from '../../ipc/workspace-cleanup/workspace-cleanup-pr-backfill'
import type { BotCleanupPreGitContext } from './workspace-cleanup-bot-evidence-collection'
import { readLocalWorktreeMeta } from './workspace-cleanup-bot-ownership'
import {
  hasStaleUnlinkedClosedPR,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'

const DAY_MS = 24 * 60 * 60 * 1000

/** Repos whose checkouts this process owns; a host served by its own orcad is that server's to clean. */
export function listWorkspaceCleanupOwnedRepos(store: RuntimeStore): Map<string, Repo> {
  const repos = new Map<string, Repo>()
  for (const repo of runtimeVisibleRepos(store)) {
    if (isRepoOnCatalogHost(repo) && !isFolderRepo(repo)) {
      repos.set(repo.id, repo)
    }
  }
  return repos
}

export function isOwnedCleanupSummary(
  summary: RuntimeWorktreePsSummary,
  repos: Map<string, Repo>
): boolean {
  return (
    repos.has(summary.repoId) &&
    summaryHostId(summary) === LOCAL_EXECUTION_HOST_ID &&
    summary.workspaceKind !== 'folder-workspace'
  )
}

function summaryActivityAt(summary: RuntimeWorktreePsSummary): number {
  return getPersistedWorkspaceCleanupActivityAt({
    lastActivityAt: summary.lastActivityAt ?? 0,
    createdAt: summary.createdAt
  })
}

/** Git evidence costs a status and merge proof per checkout; skip it where no enabled rule can fire. */
export function needsCleanupGitEvidence(
  summary: RuntimeWorktreePsSummary,
  rules: WorkspaceCleanupRules,
  now: number,
  potentialBot: boolean
): boolean {
  if (summary.isMainWorktree || summary.isPinned) {
    return false
  }
  // These reasons come only from the scan's Git and run/worker evidence.
  if (
    rules.merged.enabled ||
    rules.unchanged.enabled ||
    rules.automationRuns.enabled ||
    rules.orchestrationWorkers.enabled ||
    (rules.botWorkspaces.enabled && potentialBot)
  ) {
    return true
  }
  // Filesystem activity can only make a workspace newer, so the persisted stamp bounds the inactive rule.
  return (
    rules.inactive.enabled && now - summaryActivityAt(summary) >= rules.inactive.afterDays * DAY_MS
  )
}

export function cleanupInputWithoutGit(
  summary: RuntimeWorktreePsSummary
): WorkspaceCleanupEvaluationInput {
  const blockers: WorkspaceCleanupBlocker[] = []
  if (summary.isMainWorktree) {
    blockers.push('main-worktree')
  }
  if (summary.isPinned) {
    blockers.push('pinned')
  }
  return {
    reasons: [],
    blockers,
    lastActivityAt: summaryActivityAt(summary),
    git: { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null }
  }
}

/** Every connected window, this host's own included, reports its unsaved buffers; the session adds drafts no window holds open. Keyed by identity so path spellings match. */
export function dirtyEditorWorktreeIds(
  store: RuntimeStore,
  runtime: OrcaRuntimeService
): Set<string> {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const ids = new Set([...listClientUnsavedEditorWorktreeIds(runtime)].map(worktreeIdentityKey))
  for (const [worktreeId, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (files.some((file) => file.dirtyDraftContent !== undefined)) {
      ids.add(worktreeIdentityKey(worktreeId))
    }
  }
  return ids
}

const LIVE_AGENT_STATES: ReadonlySet<AgentStatusState> = new Set(['working', 'blocked', 'waiting'])

export function withCleanupHostBlockers(
  input: WorkspaceCleanupEvaluationInput,
  summary: RuntimeWorktreePsSummary,
  dirtyEditor: boolean
): WorkspaceCleanupEvaluationInput {
  const blockers = [...input.blockers]
  if (summary.agents.some((agent) => LIVE_AGENT_STATES.has(agent.state))) {
    blockers.push('live-agent')
  }
  // The workspace a window or phone has open; removing it would pull it out from under the user.
  if (summary.isActive) {
    blockers.push('active-workspace')
  }
  // Old hosts omit the count; current ones send zero, so absence is unknown liveness.
  if (summary.unverifiableTerminalCount !== 0) {
    blockers.push('terminal-liveness-unknown')
  }
  if (dirtyEditor) {
    blockers.push('dirty-editor-buffer')
  }
  return { ...input, blockers }
}

/** The evaluator's verdict once a live check adds its blocker; it still ranks the causes. */
export function evaluateWithCleanupBlocker(
  input: WorkspaceCleanupEvaluationInput,
  blocker: WorkspaceCleanupBlocker | null,
  policy: ResolvedWorkspaceCleanupPolicy,
  now: number
): WorkspaceCleanupEvaluation {
  return evaluateWorkspaceCleanup(
    blocker ? { ...input, blockers: [...input.blockers, blocker] } : input,
    policy,
    now
  )
}

/**
 * Selects up to `HOST_PR_BACKFILL_MAX_PER_RUN` oldest unblocked stale bot PR backfill targets
 * (plus any already in-flight reads to join) before catalog resolution.
 */
export async function findBotCleanupPRBackfillIds(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  repos: ReadonlyMap<string, Repo>
  policies: ReadonlyMap<string, ResolvedWorkspaceCleanupPolicy>
  store: RuntimeStore
  runtime: OrcaRuntimeService
  preGit: BotCleanupPreGitContext
  anyRuleEnabled: boolean
  anyGeneralRuleEnabled: boolean
  hasRepoOverride: boolean
  alreadyBackfilledIds: readonly string[]
  now: number
  signal?: AbortSignal
}): Promise<string[]> {
  if (!args.anyRuleEnabled || args.signal?.aborted) {
    return []
  }
  const done = new Set(args.alreadyBackfilledIds)
  const includePotentialBotTargets =
    (args.hasRepoOverride || !args.anyGeneralRuleEnabled) && args.preGit.potentialBotIds.size > 0
  const prCache = args.store.getGitHubCache().pr
  const orchByWorktree =
    args.preGit.orchestrationSnapshot.status === 'ok'
      ? args.preGit.orchestrationSnapshot.byWorktreeId
      : null
  const { store, runtime } = args
  const readPrVerifiedAt = (
    targetRepo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
    branch: string,
    prNumber: number
  ) => readWorkspaceCleanupPRVerifiedAt({ store, runtime, repo: targetRepo, branch, prNumber })

  const inFlightIds: string[] = []
  const candidates: { sortAt: number; target: { worktreeId: string; repo: Repo } }[] = []
  const seenAttemptKeys = new Set<string>()
  for (const summary of args.summaries) {
    const repo = args.repos.get(summary.repoId)
    const policy = args.policies.get(summary.repoId)
    if (
      summary.isMainWorktree ||
      summary.isPinned ||
      !repo ||
      !policy ||
      !hasEnabledWorkspaceCleanupRule(policy.rules)
    ) {
      continue
    }
    const isPotentialBotTarget =
      includePotentialBotTargets &&
      args.preGit.potentialBotIds.has(summary.worktreeId) &&
      policy.rules.botWorkspaces.enabled &&
      !done.has(summary.worktreeId)
    const meta = readLocalWorktreeMeta(args.store, summary.worktreeId)
    const botAssociated =
      args.preGit.potentialBotIds.has(summary.worktreeId) ||
      meta?.botOwner !== undefined ||
      orchByWorktree?.has(summary.worktreeId) === true
    if (!isPotentialBotTarget && !botAssociated) {
      continue
    }
    if (
      !isPotentialBotTarget &&
      !hasStaleUnlinkedClosedPR(
        toWorktreeReviewView(summary.branch, meta),
        repo,
        prCache,
        args.now,
        readPrVerifiedAt
      )
    ) {
      continue
    }
    const worktree: HostPRBackfillWorktree = {
      id: summary.worktreeId,
      repoId: summary.repoId,
      hostId: summary.hostId,
      branch: summary.branch,
      head: '',
      linkedPR: meta?.linkedPR ?? null,
      isMainWorktree: summary.isMainWorktree,
      linkedWorkItem: meta?.linkedWorkItem,
      linkedItems: meta?.linkedItems,
      suppressedGitHubPR: meta?.suppressedGitHubPR
    }
    const eligible = eligibleHostPRBackfillTarget(worktree, repo, null, prCache, {
      includeClosedUnlinked: true
    })
    if (eligible === null) {
      continue
    }
    const key = hostPRCacheKey(repo, summary.branch)
    if (!key) {
      continue
    }
    const attemptKey = linkedPRAttemptKey(key, eligible.linkedPR)
    if (seenAttemptKeys.has(attemptKey)) {
      continue
    }
    seenAttemptKeys.add(attemptKey)
    const state = readWorkspaceCleanupPRBackfillState({
      store,
      runtime,
      repo,
      branch: summary.branch,
      prNumber: eligible.linkedPR
    })
    if (state.inFlight) {
      inFlightIds.push(summary.worktreeId)
      continue
    }
    const entry = prCache[key]
    if (isHostPRBackfillEntryFreshOrFinal(entry, eligible.linkedPR, state, args.now)) {
      continue
    }
    candidates.push({
      sortAt: hostPRBackfillSortAt(entry, eligible.linkedPR, state),
      target: { worktreeId: summary.worktreeId, repo }
    })
  }
  const selected = await takeBoundedUnblockedBackfillTargets(
    candidates,
    HOST_PR_BACKFILL_MAX_PER_RUN,
    args.signal
  )
  return [...inFlightIds, ...selected.map((entry) => entry.worktreeId)]
}
