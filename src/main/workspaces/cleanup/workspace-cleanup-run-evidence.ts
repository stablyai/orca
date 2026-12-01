import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkerCreatedWorktree } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { splitWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  buildFolderMembership,
  folderGroupByKey,
  folderGroupOf,
  summaryHostId,
  summaryIdentity,
  type FolderMembershipIndex
} from './workspace-cleanup-folder-membership'
import {
  pairedFolderChildrenOnce,
  type PairedFolderChildren
} from './workspace-cleanup-paired-folder-children'
import {
  buildWorkspaceCleanupRef,
  dirtyEditorWorktreeIds,
  inputWithoutGit,
  mapWithBoundedConcurrency,
  mergeWorkspaceCleanupBotEvidence,
  needsGitEvidence,
  withHostBlockers
} from './workspace-cleanup-host-blockers'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { backfillWorkspaceCleanupPRCache } from '../../ipc/workspace-cleanup/workspace-cleanup-pr-backfill'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  type ResolvedWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import { collectWorkspaceCleanupBotIndex } from './workspace-cleanup-bot-evidence'
import {
  hasLiveHostWorkspaceBlocker,
  selectBotCleanupGitTargetIds,
  selectBotPRBackfillIds
} from './workspace-cleanup-bot-provenance'

const WORKTREE_PS_LIMIT = 100_000
const LIVE_AGENT_STATES = new Set(['working', 'blocked', 'waiting'])

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  policy: ResolvedWorkspaceCleanupPolicy
  input: WorkspaceCleanupEvaluationInput
  paneAgentStates: WorkspaceCleanupPaneAgentStates
  removing: boolean
  /** Its host identity; every workspace here is this host's. */
  identity: string
  /** The host identities of the worktrees its folder workspace lists, on any host. */
  folderSiblings: readonly string[]
  /** Local folder key (`folder:<id>`) when this workspace belongs to a folder on this host. */
  localFolderKey: string | null
  findPairedHeldFolders: FolderMembershipIndex['findPairedHeldFolders']
  readPairedFolderChildren: () => Promise<PairedFolderChildren>
}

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

function isOwnedSummary(summary: RuntimeWorktreePsSummary, repos: Map<string, Repo>): boolean {
  return (
    repos.has(summary.repoId) &&
    summaryHostId(summary) === LOCAL_EXECUTION_HOST_ID &&
    summary.workspaceKind !== 'folder-workspace'
  )
}

async function scanTargets(
  store: RuntimeStore,
  runtime: OrcaRuntimeService,
  worktreeIds: string[],
  signal: AbortSignal | undefined,
  includeOrchestrationDb: boolean,
  precomputedReleasedWorkers: ReadonlyMap<string, WorkerCreatedWorktree>,
  precomputedAutomationRuns: ReadonlyMap<string, AutomationRun>,
  preserveLogFilesWorktreeIds: ReadonlySet<string>
): Promise<Map<string, WorkspaceCleanupCandidate>> {
  const candidates = new Map<string, WorkspaceCleanupCandidate>()
  for (let start = 0; start < worktreeIds.length; start += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    const batch = worktreeIds.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    // Re-stat activity: a time rule must not fire on a stale persisted stamp.
    // Pass orchestration DB only when general orchestrationWorkers is enabled; bot-only scans reuse pre-indexed released workers.
    const result = await scanWorkspaceCleanup(
      store,
      { worktreeIds: batch, refreshActivity: true },
      {
        signal,
        ...(includeOrchestrationDb
          ? { getOrchestrationDb: () => runtime.getExistingOrchestrationDb() }
          : { precomputedReleasedWorkers }),
        ...(precomputedAutomationRuns.size > 0 ? { precomputedAutomationRuns } : {}),
        ...(preserveLogFilesWorktreeIds.size > 0 ? { preserveLogFilesWorktreeIds } : {})
      }
    )
    for (const candidate of result.candidates) {
      // A same-id repo row on another host scans too; only this host's checkout is evidence here.
      if (normalizeExecutionHostId(candidate.executionHostId) === LOCAL_EXECUTION_HOST_ID) {
        candidates.set(candidate.worktreeId, candidate)
      }
    }
  }
  return candidates
}

/** Every workspace this process owns, with the evidence the evaluator reads; one id narrows it for a
 * re-check, to that workspace and its folder siblings as listed now when `withFolderSiblings` is set. */
export async function collectWorkspaceCleanupWorkspaces(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  globalRules: WorkspaceCleanupRules
  now: number
  worktreeId?: string
  withFolderSiblings?: boolean
  /** Narrows a full listing to every owned member of one local folder for a group recheck. */
  folderKey?: string
  /** The scan's read of paired servers, or a fresh reader for pre-removal rechecks. */
  readPairedFolderChildren?: () => Promise<PairedFolderChildren>
  signal?: AbortSignal
}): Promise<WorkspaceCleanupWorkspace[]> {
  const { store, runtime, globalRules, now, worktreeId, folderKey, signal } = args
  const repos = listWorkspaceCleanupOwnedRepos(store)
  // A targeted re-check projects only its worktree; a folder re-check projects once for the group.
  const policies = new Map<string, ResolvedWorkspaceCleanupPolicy>()
  for (const repo of repos.values()) {
    policies.set(
      repo.id,
      resolveWorkspaceCleanupPolicy({ workspaceCleanupPolicy: globalRules }, repo)
    )
  }
  const needsFullListing = Boolean(args.withFolderSiblings || folderKey)
  const scopedWorktreeId = needsFullListing ? undefined : worktreeId
  const scopedRepoId = scopedWorktreeId ? splitWorktreeId(scopedWorktreeId)?.repoId : undefined
  const activePolicies = scopedRepoId
    ? [policies.get(scopedRepoId)].filter(Boolean)
    : [...policies.values()]
  const hasGeneralRules = activePolicies.some(
    (policy) => policy && hasEnabledGeneralWorkspaceCleanupRule(policy.rules)
  )
  if (hasGeneralRules) {
    await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeId: scopedWorktreeId, signal })
  }
  const readPs = async () => {
    const ps = await runtime.getWorktreePs(WORKTREE_PS_LIMIT, true, false, scopedWorktreeId)
    if (ps.truncated) {
      throw new Error('Could not list every workspace on this host.')
    }
    const nextMembership = buildFolderMembership(store, ps.worktrees)
    const owned = ps.worktrees.filter((summary) => isOwnedSummary(summary, repos))
    const selected =
      folderKey !== undefined
        ? folderGroupByKey(owned, folderKey, nextMembership.localFolderKeyOf)
        : args.withFolderSiblings && worktreeId !== undefined
          ? folderGroupOf(owned, worktreeId, nextMembership.siblingsOf)
          : owned
    return { membership: nextMembership, summaries: selected }
  }
  const readPairedFolderChildren =
    args.readPairedFolderChildren ?? pairedFolderChildrenOnce(runtime)
  let { membership, summaries } = await readPs()
  const botIndex = await collectWorkspaceCleanupBotIndex({
    store,
    runtime,
    summaries,
    repos,
    loadBotItems: true,
    signal
  })
  if (activePolicies.some((p) => p?.rules.botWorkspaces.enabled === true)) {
    const botBackfillIds = selectBotPRBackfillIds({
      summaries,
      policies,
      repos,
      store,
      isEligibleForPRBackfill: botIndex.isEligibleForPRBackfill,
      localFolderKeyOf: membership.localFolderKeyOf,
      siblingsOf: membership.siblingsOf,
      advanceCursor: scopedWorktreeId === undefined && folderKey === undefined
    })
    if (botBackfillIds.length > 0) {
      await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeIds: botBackfillIds, signal })
      ;({ membership, summaries } = await readPs())
    }
  }
  const preScanDirtyEditors = dirtyEditorWorktreeIds(store, runtime)
  const botGitTargetIds = selectBotCleanupGitTargetIds({
    summaries,
    rulesFor: (repoId) => policies.get(repoId)!.rules,
    dirtyEditors: preScanDirtyEditors,
    liveAgentStates: LIVE_AGENT_STATES,
    identityKeyOf: worktreeIdentityKey,
    localFolderKeyOf: membership.localFolderKeyOf,
    siblingsOf: membership.siblingsOf,
    needsGitScanForBot: botIndex.needsGitScanForBot
  })
  const gitTargets = summaries
    .filter((s) =>
      needsGitEvidence(s, policies.get(s.repoId)!.rules, now, botGitTargetIds.has(s.worktreeId))
    )
    .map((s) => s.worktreeId)
  const hasOrchestrationWorkerRule = activePolicies.some(
    (p) => p?.rules.orchestrationWorkers.enabled === true
  )
  const preScanLineage = { ...store.getAllWorkspaceLineage?.() }
  const botCandidateIds = new Set(
    summaries.filter((s) => botIndex.isBotCandidate(s)).map((s) => s.worktreeId)
  )
  const candidates =
    gitTargets.length > 0
      ? await scanTargets(
          store,
          runtime,
          gitTargets,
          signal,
          hasOrchestrationWorkerRule,
          botIndex.releasedBotWorkers(),
          botIndex.automationRuns(),
          botCandidateIds
        )
      : new Map()
  const postScanBotIndex =
    botGitTargetIds.size > 0 && !signal?.aborted
      ? await collectWorkspaceCleanupBotIndex({
          store,
          runtime,
          summaries: summaries.filter((s) => botGitTargetIds.has(s.worktreeId)),
          repos,
          loadBotItems: true,
          preScanLineage,
          signal
        })
      : null
  const scanned = new Set(gitTargets)
  // Bound cold-journal evaluation concurrency and honor AbortSignal so large fleets never burst uncancellable reads.
  const botResults = await mapWithBoundedConcurrency(summaries, 2, async (summary) => {
    const candidate = candidates.get(summary.worktreeId)
    const baseInput: WorkspaceCleanupEvaluationInput = candidate
      ? candidate
      : scanned.has(summary.worktreeId)
        ? { ...inputWithoutGit(summary), blockers: ['git-status-error'] }
        : inputWithoutGit(summary)
    const folderSiblings = membership.siblingsOf(summary)
    const localFolderKey = membership.localFolderKeyOf(summary)
    const activeBot =
      postScanBotIndex && botGitTargetIds.has(summary.worktreeId) ? postScanBotIndex : botIndex
    const hasHostBlocker = hasLiveHostWorkspaceBlocker(
      summary,
      preScanDirtyEditors,
      LIVE_AGENT_STATES,
      worktreeIdentityKey(summary.worktreeId)
    )
    const bot = await activeBot.evaluate(
      summary,
      baseInput.git.merge,
      localFolderKey,
      folderSiblings,
      hasHostBlocker,
      hasEnabledGeneralWorkspaceCleanupRule(policies.get(summary.repoId)!.rules)
    )
    return { summary, candidate, baseInput, folderSiblings, localFolderKey, bot }
  })
  // Read dirty editors AFTER every async scan/recheck/usage-limit await so late drafts are never missed.
  const finalDirtyEditors = dirtyEditorWorktreeIds(store, runtime)
  return botResults.map(
    ({ summary, candidate, baseInput, folderSiblings, localFolderKey, bot }) => {
      const repo = repos.get(summary.repoId)!
      return {
        ref: buildWorkspaceCleanupRef(summary, repo, candidate?.executionHostId),
        repo,
        policy: policies.get(summary.repoId)!,
        input: withHostBlockers(
          mergeWorkspaceCleanupBotEvidence(baseInput, bot),
          summary,
          summary.agents.some((agent) => LIVE_AGENT_STATES.has(agent.state)),
          finalDirtyEditors.has(worktreeIdentityKey(summary.worktreeId))
        ),
        paneAgentStates: new Map(summary.agents.map((agent) => [agent.paneKey, agent.state])),
        removing: summary.removing === true,
        identity: summaryIdentity(summary),
        folderSiblings,
        localFolderKey,
        findPairedHeldFolders: membership.findPairedHeldFolders,
        readPairedFolderChildren
      }
    }
  )
}
