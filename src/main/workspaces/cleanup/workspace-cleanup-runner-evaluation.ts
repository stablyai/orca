import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type {
  WorkspaceCleanupRules,
  WorkspaceCleanupRepoOverride
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import {
  evaluateWorkspaceCleanupPass,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import { runWithGitCause } from '../../observability/git-operation-cause'
export const RUNNER_GIT_CAUSE = {
  family: 'cleanup',
  reason: 'cleanup-runner',
  cache: 'uncached'
} as const
export function createWorkspaceCleanupRunnerEvaluation(
  deps: WorkspaceCleanupRunnerDeps,
  signal: AbortSignal
) {
  return (
    globalRules: WorkspaceCleanupRules,
    now: number,
    readAutomationIndex?: () => BotAutomationIndex,
    gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass,
    repoOverride?: WorkspaceCleanupRepoOverride,
    onlyWorktreeIds?: ReadonlySet<string>
  ): Promise<DecidedCleanupWorkspace[]> =>
    runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
      evaluateWorkspaceCleanupPass({
        ...deps,
        globalRules,
        now,
        reviewNow: () => Date.now(),
        readAutomationIndex,
        gitEvidenceReuse,
        repoOverride,
        onlyWorktreeIds,
        signal
      })
    )
}

export type WorkspaceCleanupRunnerDeps = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  historyDirectory: string
}
