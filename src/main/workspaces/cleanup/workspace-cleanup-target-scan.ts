import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { refusedRepoKey, refusedRepos } from './workspace-cleanup-refused-repo-rows'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import type { WorkspaceCleanupCatalogCheck } from '../../ipc/workspace-cleanup/workspace-cleanup-progress-emitter'
import {
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import { cleanupInputWithoutGit } from './workspace-cleanup-host-evidence'

/** Git evidence for these worktrees, and the repos refused because their distro is stopped. */
export async function scanCleanupTargets(
  store: RuntimeStore,
  runtime: OrcaRuntimeService,
  worktreeIds: string[],
  signal: AbortSignal | undefined,
  readAutomationIndex: () => BotAutomationIndex,
  gitEvidenceReuse: WorkspaceCleanupGitEvidencePass | undefined,
  catalogCheck: WorkspaceCleanupCatalogCheck
): Promise<{
  candidates: Map<string, WorkspaceCleanupCandidate>
  refused: ReturnType<typeof refusedRepos>
}> {
  const candidates = new Map<string, WorkspaceCleanupCandidate>()
  const refused: ReturnType<typeof refusedRepos> = new Map()
  const verified = catalogCheck === 'verify' ? new Set<string>() : undefined
  for (let start = 0; start < worktreeIds.length; start += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    const batch = worktreeIds.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    // Re-stat activity: a time rule must not fire on a stale persisted stamp.
    const result = await scanWorkspaceCleanup(
      store,
      { worktreeIds: batch, refreshActivity: true },
      // Without the orchestration store the scan can't prove a worker was released.
      {
        signal,
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
        findAutomationRun: (runId) => {
          const runRead = readAutomationIndex().readRun(runId)
          return runRead.status === 'ok' ? runRead.run : undefined
        },
        gitEvidenceReuse,
        catalogCheck: (repoId) => (verified?.has(repoId) ? 'reuse' : catalogCheck)
      }
    )
    for (const [repo, distro] of refusedRepos(result)) {
      refused.set(repo, distro)
    }
    for (const candidate of result.candidates) {
      // A same-id repo row on another host scans too; only this host's checkout is evidence here.
      if (normalizeExecutionHostId(candidate.executionHostId) === LOCAL_EXECUTION_HOST_ID) {
        verified?.add(candidate.repoId)
        candidates.set(candidate.worktreeId, candidate)
      }
    }
  }
  return { candidates, refused }
}

/** The scan gave this target no row: its repo was refused for a stopped distro, or Git no longer lists it. */
export function unscannedCleanupInput(
  summary: RuntimeWorktreePsSummary,
  refused: ReturnType<typeof refusedRepos>
): WorkspaceCleanupEvaluationInput {
  const input = cleanupInputWithoutGit(summary)
  const repo = refusedRepoKey(summary.repoId, LOCAL_EXECUTION_HOST_ID)
  return refused.has(repo)
    ? {
        ...input,
        blockers: ['wsl-stopped'],
        git: { ...input.git, stoppedWslDistro: refused.get(repo) }
      }
    : { ...input, blockers: ['git-status-error'] }
}
