import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getEffectiveHooksAsync } from '../../workspace-hooks/hooks'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluation
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type { BotUsageLimitHoldChecker } from './workspace-cleanup-bot-usage-limit'
import { evaluateWithCleanupBlocker } from './workspace-cleanup-host-evidence'
import {
  readWorkspaceCleanupTerminalActivity,
  TERMINAL_ACTIVITY_BLOCKER
} from './workspace-cleanup-terminal-activity'

export async function decideWorkspaceCleanup(
  runtime: OrcaRuntimeService,
  workspace: WorkspaceCleanupWorkspace,
  now: number,
  usageLimitChecker: BotUsageLimitHoldChecker | null
): Promise<WorkspaceCleanupEvaluation> {
  if (workspace.removing) {
    return { action: 'keep', cause: 'removing' }
  }
  const evaluation = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
  if (evaluation.action === 'keep') {
    return evaluation
  }
  const { reason } = evaluation
  // An unattended run never runs repo scripts nobody approved, and never skips the teardown they do.
  // The checkout's own orca.yaml can add one the repo root lacks.
  if (
    (await getEffectiveHooksAsync(workspace.repo))?.scripts.archive ||
    (await getEffectiveHooksAsync(workspace.repo, workspace.ref.path))?.scripts.archive
  ) {
    return { action: 'keep', cause: 'archive-script', reason }
  }
  const terminals = await readWorkspaceCleanupTerminalActivity(
    runtime,
    workspace.ref.worktreeId,
    workspace.paneAgentStates
  )
  const terminalBlocker = TERMINAL_ACTIVITY_BLOCKER[terminals]
  if (terminalBlocker) {
    // Probed only for a would-remove verdict; the evaluator still owns the cause and its priority.
    return evaluateWithCleanupBlocker(workspace.input, terminalBlocker, workspace.policy, now)
  }
  // Cold usage-limit reads run ONLY after every cheaper blocker and live terminal check passed.
  if (usageLimitChecker) {
    const waitOutcome = await usageLimitChecker.checkWorkspace({
      worktreeId: workspace.ref.worktreeId,
      path: workspace.ref.path,
      repo: workspace.repo
    })
    if (waitOutcome !== 'none') {
      return evaluateWithCleanupBlocker(
        workspace.input,
        waitOutcome === 'waiting' ? 'bot-work-active' : 'bot-storage-unverified',
        workspace.policy,
        now
      )
    }
  }
  return evaluation
}
