import { errorMessage } from '../../../../shared/errors/error-message'
import type {
  CreateWorktreeResult,
  SetupTrustMismatch
} from '../../../../shared/worktree/create-types'
import { CREATED_WORKSPACE_MODEL_REFUSAL } from '../../../../shared/agent-launch/contracts/agent-launch-replay-refusal'
import { VibeTerminalStartupRefusal } from '../../../managed-data-accounts/vibe-terminal-startup-refusal'
import { OrchestrationError } from '../../orchestration/orchestration-error'

/** Only a refusal before workspace creation proves the launch had no effects. */
export class WorktreeModelStartupRefusal extends OrchestrationError {}

export class CreatedWorkspaceModelRefusal extends OrchestrationError {
  constructor(
    readonly worktree: CreateWorktreeResult['worktree'],
    cause: unknown,
    readonly setupTrustMismatch?: SetupTrustMismatch
  ) {
    super(
      'agent_session_operation_unknown',
      `Workspace created at ${worktree.path}. Agent startup refused. ${errorMessage(cause)}`,
      {
        launchOutcome: CREATED_WORKSPACE_MODEL_REFUSAL,
        effectsApplied: true,
        worktreeId: worktree.id,
        ...(setupTrustMismatch ? { setupTrustMismatch } : {})
      }
    )
  }
}

export function throwCreatedModelRefusal(
  worktree: CreateWorktreeResult['worktree'],
  cause: unknown,
  setupTrustMismatch?: SetupTrustMismatch,
  activate?: (repoId: string, worktreeId: string) => void
): void {
  if (cause instanceof VibeTerminalStartupRefusal || cause instanceof WorktreeModelStartupRefusal) {
    activate?.(worktree.repoId, worktree.id)
    throw new CreatedWorkspaceModelRefusal(worktree, cause, setupTrustMismatch)
  }
}

/** Ordinary creation succeeded even when admission refused its first agent. */
export function recoverCreatedWorktree(error: unknown): CreateWorktreeResult {
  if (!(error instanceof CreatedWorkspaceModelRefusal)) {
    throw error
  }
  return {
    worktree: error.worktree,
    startupRefused: true,
    warning: error.message,
    ...(error.setupTrustMismatch ? { setupTrustMismatch: error.setupTrustMismatch } : {})
  }
}
