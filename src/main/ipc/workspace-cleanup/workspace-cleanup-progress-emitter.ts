import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { DiscoveredLocalCleanupRepo } from './workspace-cleanup-worktree-listing'
import type { ManualScanBotHoldsPass } from './workspace-cleanup-scan-bot-holds-pass'
import type { WorkspaceCleanupReleasedWorkerLookup } from './workspace-cleanup-orchestration-workers'
import type {
  WorkspaceCleanupAutomationRunLookup,
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanError,
  WorkspaceCleanupScanProgress
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { appendWorkspaceCleanupItems } from './workspace-cleanup-scan-primitives'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { WorkspaceCleanupGitEvidencePass } from './workspace-cleanup-git-evidence-reuse'
import type { WorkspaceCleanupBotHoldsRuntime } from './workspace-cleanup-scan-bot-holds'
import type { WorkspaceCleanupGiteaReviews } from '../../workspaces/cleanup/workspace-cleanup-gitea-review'

const WORKSPACE_CLEANUP_PROGRESS_EMIT_INTERVAL_MS = 100

export type WorkspaceCleanupScanOptions = {
  onProgress?: (progress: WorkspaceCleanupScanProgress) => void
  signal?: AbortSignal
  /** The scanning host's orchestration database, so released workers' workspaces can be classified. */
  getOrchestrationDb?: () => OrchestrationDb | null
  /** Manual review scans supply the host runtime so bot holds evaluate once per scan. */
  botHoldsRuntime?: WorkspaceCleanupBotHoldsRuntime
  /** Pass-scoped automation run lookup so repeated scans reuse one index unless invalidated. */
  findAutomationRun?: WorkspaceCleanupAutomationRunLookup
  /** Background runner only; manual scans always read fresh evidence. */
  gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
  /** Provider answers collected before the offline scan; a runner shares them across batches. */
  giteaReviews?: WorkspaceCleanupGiteaReviews
}

export type WorkspaceCleanupScanRepoProgress = {
  onWorktreesDiscovered?: (count: number) => void
  onCandidateScanned?: (candidate: WorkspaceCleanupCandidate) => void
  onErrors?: (errors: WorkspaceCleanupScanError[]) => void
}

export type WorkspaceCleanupProgressEmitter = {
  addDiscovered: (count: number) => void
  addCandidate: (candidate: WorkspaceCleanupCandidate) => void
  addErrors: (errors: WorkspaceCleanupScanError[]) => void
  flush: () => void
}

/** Caps renderer projection churn while preserving an immediate final progress state. */
export function createWorkspaceCleanupProgressEmitter(
  scanId: string | undefined,
  scannedAt: number,
  options: WorkspaceCleanupScanOptions
): WorkspaceCleanupProgressEmitter {
  const errors: WorkspaceCleanupScanError[] = []
  let pendingCandidates: WorkspaceCleanupCandidate[] = []
  let totalWorktreeCount = 0
  let scannedWorktreeCount = 0
  let dirty = false
  let emittedInitialDiscovery = false
  let timer: NodeJS.Timeout | null = null
  const flush = (): void => {
    if (!scanId || !dirty) {
      return
    }
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    dirty = false
    const candidates = pendingCandidates
    pendingCandidates = []
    options.onProgress?.({
      scanId,
      scannedAt,
      totalWorktreeCount,
      scannedWorktreeCount,
      candidates,
      errors: [...errors],
      candidateMode: 'append'
    })
  }
  const schedule = (): void => {
    if (!scanId) {
      return
    }
    dirty = true
    timer ??= setTimeout(flush, WORKSPACE_CLEANUP_PROGRESS_EMIT_INTERVAL_MS)
  }
  return {
    addDiscovered: (count) => {
      totalWorktreeCount += count
      schedule()
      if (!emittedInitialDiscovery) {
        emittedInitialDiscovery = true
        flush()
      }
    },
    addCandidate: (candidate) => {
      pendingCandidates.push(candidate)
      scannedWorktreeCount += 1
      schedule()
    },
    addErrors: (newErrors) => {
      appendWorkspaceCleanupItems(errors, newErrors)
      schedule()
    },
    flush
  }
}

export type WorkspaceCleanupLocalRepoScanArgs = {
  store: RuntimeStore
  discovered: DiscoveredLocalCleanupRepo
  scannedAt: number
  prCache: PRCacheView<PRInfo>
  giteaReviews: WorkspaceCleanupGiteaReviews
  findAutomationRun: WorkspaceCleanupAutomationRunLookup
  findReleasedWorker?: WorkspaceCleanupReleasedWorkerLookup
  getOrchestrationDb?: WorkspaceCleanupScanOptions['getOrchestrationDb']
  gitEvidenceReuse?: WorkspaceCleanupScanOptions['gitEvidenceReuse']
  botHoldsPass: ManualScanBotHoldsPass | null
  refreshTargetActivity: boolean
  includeAllWorkspaces: boolean
  skipGitWorktreeIds: Set<string>
  signal?: AbortSignal
} & WorkspaceCleanupScanRepoProgress
