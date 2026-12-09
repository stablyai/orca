import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type {
  WorkspaceCleanupAutomationRunLookup,
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  discoverWorkspaceCleanupRepo,
  type DiscoveredLocalCleanupRepo
} from './workspace-cleanup-worktree-listing'
import {
  resolvePersistedWorkspaceCleanupActivityWorktree,
  resolveWorkspaceCleanupActivityWithTimeout,
  type WorkspaceCleanupFsActivityCache
} from './workspace-cleanup-activity'
import {
  buildWorkspaceCleanupCandidate,
  buildWorkspaceCleanupCandidateFromError,
  createWorkspaceCleanupAutomationRunLookup,
  isWorkspaceInactiveForCleanup
} from './workspace-cleanup-candidate'
import {
  WorkspaceCleanupScanCancelledError,
  appendWorkspaceCleanupItems,
  mapWorkspaceCleanupWithConcurrency,
  throwIfWorkspaceCleanupScanAborted
} from './workspace-cleanup-scan-primitives'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import {
  createWorkspaceCleanupProgressEmitter,
  type WorkspaceCleanupScanOptions,
  type WorkspaceCleanupScanRepoProgress
} from './workspace-cleanup-progress-emitter'
import {
  getTargetWorktreeIdsByRepo,
  hasTargetedWorkspaceCleanupScan
} from './workspace-cleanup-scan-targets'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import {
  createWorkspaceCleanupReleasedWorkerLookup,
  type WorkspaceCleanupReleasedWorkerLookup
} from './workspace-cleanup-orchestration-workers'
import {
  collectManualScanBotHoldsSnapshot,
  type ManualScanBotHoldsSnapshot
} from './workspace-cleanup-scan-bot-holds'

const WORKTREE_SCAN_CONCURRENCY = 3
// Overlap repo scans to avoid summing SSH listing round-trip latency.
const REPO_SCAN_CONCURRENCY = 2

export async function scanWorkspaceCleanup(
  store: RuntimeStore,
  args: WorkspaceCleanupScanArgs = {},
  options: WorkspaceCleanupScanOptions = {}
): Promise<WorkspaceCleanupScanResult> {
  throwIfWorkspaceCleanupScanAborted(options.signal)
  const scannedAt = Date.now()
  const targetWorktreeIdsByRepo = getTargetWorktreeIdsByRepo(args)
  if (hasTargetedWorkspaceCleanupScan(args) && targetWorktreeIdsByRepo.size === 0) {
    return { scannedAt, candidates: [], errors: [] }
  }
  const allRepos = store.getRepos()
  // Hidden source rows (an SSH host now served by its own orcad) are that server's to scan.
  const visibleRepos = runtimeVisibleRepos(store)
  const repos =
    targetWorktreeIdsByRepo.size > 0
      ? visibleRepos.filter((repo) => targetWorktreeIdsByRepo.has(repo.id))
      : visibleRepos
  const repoOwnerCountById = new Map<string, number>()
  for (const repo of allRepos) {
    repoOwnerCountById.set(repo.id, (repoOwnerCountById.get(repo.id) ?? 0) + 1)
  }
  // One snapshot per scan: merged-review evidence reads it without the network.
  const prCache = store.getGitHubCache().pr
  const scopedTargetWorktreeIds =
    targetWorktreeIdsByRepo.size > 0
      ? [...targetWorktreeIdsByRepo.values()].flatMap((ids) => [...ids])
      : undefined
  const findReleasedWorker = scopedTargetWorktreeIds
    ? createWorkspaceCleanupReleasedWorkerLookup(
        store,
        options.getOrchestrationDb,
        scopedTargetWorktreeIds,
        options.signal
      )
    : undefined
  const progress = createWorkspaceCleanupProgressEmitter(args.scanId, scannedAt, options)
  const errors: WorkspaceCleanupScanResult['errors'] = []
  const candidates: WorkspaceCleanupCandidate[] = []
  const includeAllWorkspaces = args.includeAllWorkspaces === true
  const refreshTargetActivity = args.worktreeId !== undefined || args.refreshActivity === true
  const skipGitWorktreeIds = new Set(args.skipGitWorktreeIds ?? [])

  try {
    const discovered = await mapWorkspaceCleanupWithConcurrency(
      repos,
      REPO_SCAN_CONCURRENCY,
      async (repo) => {
        throwIfWorkspaceCleanupScanAborted(options.signal)
        return discoverWorkspaceCleanupRepo({
          store,
          repo,
          repoOwnerCount: repoOwnerCountById.get(repo.id) ?? 1,
          scannedAt,
          targetWorktreeIds: targetWorktreeIdsByRepo.get(repo.id),
          includeAllWorkspaces,
          signal: options.signal,
          onWorktreesDiscovered: progress.addDiscovered,
          onCandidateScanned: progress.addCandidate,
          onErrors: progress.addErrors
        })
      }
    )
    const localRepos: DiscoveredLocalCleanupRepo[] = []
    for (const entry of discovered) {
      if ('result' in entry) {
        appendWorkspaceCleanupItems(candidates, entry.result.candidates)
        appendWorkspaceCleanupItems(errors, entry.result.errors)
      } else {
        localRepos.push(entry)
      }
    }
    const botHolds = options.botHoldsRuntime
      ? await collectManualScanBotHoldsSnapshot({
          store,
          runtime: options.botHoldsRuntime,
          getOrchestrationDb: options.getOrchestrationDb,
          prCache,
          entries: localRepos.flatMap(({ repo, candidateWorktrees }) =>
            candidateWorktrees.map((worktree) => ({ repo, worktree }))
          ),
          scannedAt,
          signal: options.signal
        })
      : null
    // Reuse the bot-hold snapshot's lazy automation index so listAutomationRuns() runs at most once per scan.
    const findAutomationRun =
      options.findAutomationRun ??
      botHolds?.automationIndex.getRun ??
      createWorkspaceCleanupAutomationRunLookup(store)
    const repoResults = await mapWorkspaceCleanupWithConcurrency(
      localRepos,
      REPO_SCAN_CONCURRENCY,
      async (entry) => {
        throwIfWorkspaceCleanupScanAborted(options.signal)
        return scanLocalRepoWorkspaces({
          store,
          discovered: entry,
          scannedAt,
          prCache,
          findAutomationRun,
          findReleasedWorker,
          getOrchestrationDb: options.getOrchestrationDb,
          gitEvidenceReuse: options.gitEvidenceReuse,
          botHolds,
          refreshTargetActivity,
          includeAllWorkspaces,
          skipGitWorktreeIds,
          signal: options.signal,
          onWorktreesDiscovered: progress.addDiscovered,
          onCandidateScanned: progress.addCandidate
        })
      }
    )
    for (const result of repoResults) {
      appendWorkspaceCleanupItems(candidates, result.candidates)
      appendWorkspaceCleanupItems(errors, result.errors)
    }
    return { scannedAt, candidates, errors }
  } finally {
    progress.flush()
  }
}

async function scanLocalRepoWorkspaces(
  args: {
    store: RuntimeStore
    discovered: DiscoveredLocalCleanupRepo
    scannedAt: number
    prCache: PRCacheView<PRInfo>
    findAutomationRun: WorkspaceCleanupAutomationRunLookup
    findReleasedWorker?: WorkspaceCleanupReleasedWorkerLookup
    getOrchestrationDb?: WorkspaceCleanupScanOptions['getOrchestrationDb']
    gitEvidenceReuse?: WorkspaceCleanupScanOptions['gitEvidenceReuse']
    botHolds: ManualScanBotHoldsSnapshot | null
    refreshTargetActivity: boolean
    includeAllWorkspaces: boolean
    skipGitWorktreeIds: Set<string>
    signal?: AbortSignal
  } & WorkspaceCleanupScanRepoProgress
): Promise<WorkspaceCleanupScanResult> {
  const {
    store,
    discovered,
    scannedAt,
    prCache,
    findAutomationRun,
    getOrchestrationDb,
    botHolds,
    refreshTargetActivity,
    includeAllWorkspaces,
    skipGitWorktreeIds,
    signal,
    onWorktreesDiscovered,
    onCandidateScanned
  } = args
  const { repo, route, mergedWorktrees, candidateWorktrees, localGitOptions, targetWorktreeIds } =
    discovered
  // Discover all targeted/full-list rows upfront so progress does not stay near 100%.
  const reportDiscoveredUpfront = targetWorktreeIds !== undefined || includeAllWorkspaces
  if (reportDiscoveredUpfront && candidateWorktrees.length > 0) {
    onWorktreesDiscovered?.(candidateWorktrees.length)
  }
  // Stat cannot cancel: after one timeout, use persisted activity rather than queueing more work on a hung mount.
  let activityStatsUnavailable = false
  const fsActivityCache: WorkspaceCleanupFsActivityCache = new Map()
  const repoRefs = createWorkspaceCleanupRepoRefs(repo, signal)
  const gitEvidenceReuse = args.gitEvidenceReuse?.forRepo(repo, prCache, repoRefs, signal)
  const findReleasedWorker =
    args.findReleasedWorker ??
    createWorkspaceCleanupReleasedWorkerLookup(
      store,
      getOrchestrationDb,
      candidateWorktrees.map((worktree) => worktree.id),
      signal
    )
  const candidatesWithSkipped = await mapWorkspaceCleanupWithConcurrency(
    candidateWorktrees,
    WORKTREE_SCAN_CONCURRENCY,
    async (worktree) => {
      throwIfWorkspaceCleanupScanAborted(signal)
      // Filesystem activity protects external worktrees missing Orca stamps from deletion suggestions.
      const persistedActivityWorktree = resolvePersistedWorkspaceCleanupActivityWorktree(worktree)
      const persistedActivityIsRecent = !isWorkspaceInactiveForCleanup(
        persistedActivityWorktree,
        scannedAt
      )
      const worktreeWithActivity =
        activityStatsUnavailable ||
        (targetWorktreeIds ? !refreshTargetActivity : persistedActivityIsRecent)
          ? persistedActivityWorktree
          : await resolveWorkspaceCleanupActivityWithTimeout(
              route,
              worktree,
              () => {
                activityStatsUnavailable = true
                gitEvidenceReuse?.markFilesystemStalled()
              },
              signal,
              fsActivityCache
            )
      const isInactive = isWorkspaceInactiveForCleanup(worktreeWithActivity, scannedAt)
      if (!targetWorktreeIds && !includeAllWorkspaces && !isInactive) {
        return null
      }
      if (!reportDiscoveredUpfront) {
        onWorktreesDiscovered?.(1)
      }
      const rawCandidate = await buildWorkspaceCleanupCandidate({
        repo,
        worktree: worktreeWithActivity,
        scannedAt,
        route,
        prCache,
        // Defer Git for active rows during fleet scans; forced removal preflight and prunable rows read fresh evidence.
        skipGit:
          skipGitWorktreeIds.has(worktreeWithActivity.id) ||
          (!isInactive && !worktreeWithActivity.prunable),
        forceGitCheck: Boolean(targetWorktreeIds),
        findAutomationRun,
        releasedWorker: await findReleasedWorker(worktreeWithActivity, mergedWorktrees),
        signal,
        repoRefs,
        gitEvidenceReuse,
        localGitOptions
      }).catch((error) => {
        if (error instanceof WorkspaceCleanupScanCancelledError) {
          throw error
        }
        console.error('Workspace cleanup candidate scan failed', error)
        return buildWorkspaceCleanupCandidateFromError(repo, worktreeWithActivity, scannedAt)
      })
      const candidate = botHolds
        ? await botHolds.annotateCandidate(repo, rawCandidate)
        : rawCandidate
      onCandidateScanned?.(candidate)
      return candidate
    }
  )
  const candidates = candidatesWithSkipped.filter(
    (candidate): candidate is WorkspaceCleanupCandidate => candidate !== null
  )

  return { scannedAt, candidates, errors: [] }
}
