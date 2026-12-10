import { CREATED_WORKSPACE_MODEL_REFUSAL } from '../../../../shared/agent-launch/contracts/agent-launch-replay-refusal'
import { VibeTerminalStartupRefusal } from '../../../mistral-vibe/vibe-worktree-startup'
import { OrchestrationError } from '../../orchestration/orchestration-error'

/** Only a refusal before workspace creation proves the launch had no effects. */
export class WorktreeModelStartupRefusal extends OrchestrationError {}

export class CreatedWorkspaceModelRefusal extends OrchestrationError {
  constructor(worktree: { id: string; path: string }, cause: unknown) {
    super(
      'agent_session_operation_unknown',
      `Workspace created at ${worktree.path}. Agent startup refused. ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        launchOutcome: CREATED_WORKSPACE_MODEL_REFUSAL,
        effectsApplied: true,
        worktreeId: worktree.id
      }
    )
  }
}

export function throwCreatedModelRefusal(
  worktree: { id: string; path: string; repoId: string },
  cause: unknown,
  activate?: (repoId: string, worktreeId: string) => void
): void {
  if (cause instanceof VibeTerminalStartupRefusal || cause instanceof WorktreeModelStartupRefusal) {
    activate?.(worktree.repoId, worktree.id)
    throw new CreatedWorkspaceModelRefusal(worktree, cause)
  }
}
