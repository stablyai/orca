import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type {
  WorkspaceCleanupAutomationRunLookup,
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult
} from '#shared/workspace-cleanup/workspace-cleanup'
import { distroKeptStopped } from '../../../git/worktrees/catalog/worktree-stopped-distro'
import {
  createWorkspaceCleanupListing,
  discoverWorkspaceCleanupRepo,
  type DiscoveredLocalCleanupRepo
} from './workspace-cleanup-worktree-listing'
import { resolvePersistedWorkspaceCleanupActivityWorktree } from './workspace-cleanup-activity'
import {
  buildWorkspaceCleanupCandidate,
  buildWorkspaceCleanupCandidateFromError,
  createWorkspaceCleanupAutomationRunLookup,
  isWorkspaceInactiveForCleanup
} from './workspace-cleanup-candidate'
import {
  REPO_SCAN_CONCURRENCY,
  WORKTREE_SCAN_CONCURRENCY,
  WorkspaceCleanupScanCancelledError,
  appendWorkspaceCleanupItems,
  mapWorkspaceCleanupWithConcurrency,
  throwIfWorkspaceCleanupScanAborted
} from './workspace-cleanup-scan-primitives'
import { isWorkspaceCleanupLockedByGit } from './workspace-cleanup-git-lock'
import {
  createCleanupRepoReads,
  type CleanupRepoReads,
  readActivityWithCompanions
} from './workspace-cleanup-companion-evidence'
import {
  createWorkspaceCleanupProgressEmitter,
  type WorkspaceCleanupScanOptions,
  type WorkspaceCleanupScanRepoProgress
} from './workspace-cleanup-progress-emitter'
import {
  getTargetWorktreeIdsByRepo,
  hasTargetedWorkspaceCleanupScan
} from './workspace-cleanup-scan-targets'
import { runtimeVisibleRepos } from '../../../runtime/workspaces/catalog/runtime-visible-catalog'
import {
  createWorkspaceCleanupReleasedWorkerLookup,
  type WorkspaceCleanupReleasedWorkerLookup
} from './workspace-cleanup-orchestration-workers'
import type { ManualScanBotHoldsSnapshot } from './workspace-cleanup-scan-bot-holds'
import {
  createManualScanBotHoldsPass,
  memoizeOrchestrationDbGetter,
  type ManualScanBotHoldsPass
} from './workspace-cleanup-scan-bot-holds-pass'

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
  const getOrchestrationDb = memoizeOrchestrationDbGetter(options.getOrchestrationDb)
  const findReleasedWorker = scopedTargetWorktreeIds
    ? createWorkspaceCleanupReleasedWorkerLookup(
        store,
        getOrchestrationDb,
        scopedTargetWorktreeIds,
        options.signal
      )
    : undefined
  const passId = args.worktreeIds?.length ? args.catalogPassId : undefined
  const catalogCheck = options.catalogCheck ?? (passId ? () => ({ passId }) : undefined)
  const listing = createWorkspaceCleanupListing(store, options.signal, catalogCheck)
  const repoReads = createCleanupRepoReads(
    store,
    listing,
    prCache,
    options.gitEvidenceReuse,
    options.signal
  )
  const progress = createWorkspaceCleanupProgressEmitter(args.scanId, scannedAt, options)
  const errors: WorkspaceCleanupScanResult['errors'] = []
  const candidates: WorkspaceCleanupCandidate[] = []
  const includeAllWorkspaces = args.includeAllWorkspaces === true
  const refreshTargetActivity = args.worktreeId !== undefined || args.refreshActivity === true
  const skipGitWorktreeIds = new Set(args.skipGitWorktreeIds ?? [])

  const botHoldsPass = options.botHoldsRuntime
    ? createManualScanBotHoldsPass({
        store,
        runtime: options.botHoldsRuntime,
        getOrchestrationDb,
        prCache,
        scannedAt,
        signal: options.signal
      })
    : null
  // Reuse the bot-hold pass's lazy automation index so listAutomationRuns() runs at most once per scan.
  const findAutomationRun =
    options.findAutomationRun ??
    botHoldsPass?.automationIndex.getRun ??
    createWorkspaceCleanupAutomationRunLookup(store)

  try {
    const repoResults = await mapWorkspaceCleanupWithConcurrency(
      repos,
      REPO_SCAN_CONCURRENCY,
      async (repo) => {
        throwIfWorkspaceCleanupScanAborted(options.signal)
        const discovered = await discoverWorkspaceCleanupRepo({
          store,
          repo,
          repoOwnerCount: repoOwnerCountById.get(repo.id) ?? 1,
          scannedAt,
          targetWorktreeIds: targetWorktreeIdsByRepo.get(repo.id),
          listing,
          includeAllWorkspaces,
          onWorktreesDiscovered: progress.addDiscovered,
          onCandidateScanned: progress.addCandidate,
          onErrors: progress.addErrors
        })
        if ('result' in discovered) {
          return discovered.result
        }
        return scanLocalRepoWorkspaces({
          store,
          discovered,
          scannedAt,
          prCache,
          findAutomationRun,
          findReleasedWorker,
          getOrchestrationDb,
          repoReads,
          botHoldsPass,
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
    repoReads: CleanupRepoReads
    botHoldsPass: ManualScanBotHoldsPass | null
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
    botHoldsPass,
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
  let repoBotHoldsPromise: Promise<ManualScanBotHoldsSnapshot | null> | undefined
  const getRepoBotHolds = (): Promise<ManualScanBotHoldsSnapshot | null> | null => {
    if (!botHoldsPass || candidateWorktrees.length === 0) {
      return null
    }
    if (!repoBotHoldsPromise) {
      repoBotHoldsPromise = botHoldsPass.forRepo(repo, candidateWorktrees)
      // Observe rejections so an abort in candidate scanning never leaves an unhandled rejection.
      void repoBotHoldsPromise.catch(() => {})
    }
    return repoBotHoldsPromise
  }
  if (reportDiscoveredUpfront) {
    getRepoBotHolds()
  }
  const findReleasedWorker =
    args.findReleasedWorker ??
    createWorkspaceCleanupReleasedWorkerLookup(
      store,
      args.getOrchestrationDb,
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
      // Unasked reads must not boot a stopped distro; the row waits until it runs.
      const wslStopped = (await distroKeptStopped(worktree.path)) !== null
      const companions = await args.repoReads.companionsOf(worktree)
      const {
        worktree: worktreeWithActivity,
        activityUnreadable,
        companionActivityUnreadable,
        unreadableActivityRepos
      } = wslStopped || (targetWorktreeIds ? !refreshTargetActivity : persistedActivityIsRecent)
        ? {
            worktree: persistedActivityWorktree,
            activityUnreadable: false,
            companionActivityUnreadable: false,
            unreadableActivityRepos: []
          }
        : await readActivityWithCompanions(args.repoReads, route, { repo, worktree, companions })
      const isInactive = isWorkspaceInactiveForCleanup(worktreeWithActivity, scannedAt)
      if (!targetWorktreeIds && !includeAllWorkspaces && !isInactive) {
        return null
      }
      if (!reportDiscoveredUpfront) {
        onWorktreesDiscovered?.(1)
      }
      const lockedByGit =
        (await isWorkspaceCleanupLockedByGit(worktree, discovered, signal)) ||
        companions.some((companion) => companion.lockedByGit)
      const rawCandidate = await buildWorkspaceCleanupCandidate({
        repo,
        worktree: worktreeWithActivity,
        lockedByGit,
        wslStopped,
        activityUnreadable,
        companionActivityUnreadable,
        unreadableActivityRepos,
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
        repoReads: args.repoReads,
        companions,
        localGitOptions
      }).catch((error) => {
        if (error instanceof WorkspaceCleanupScanCancelledError) {
          throw error
        }
        console.error('Workspace cleanup candidate scan failed', error)
        return buildWorkspaceCleanupCandidateFromError(
          repo,
          worktreeWithActivity,
          scannedAt,
          lockedByGit,
          activityUnreadable
        )
      })
      const botHolds = await getRepoBotHolds()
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
