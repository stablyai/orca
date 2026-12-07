import {
  classifyWorktreeRemovalFailure,
  type WorktreeRemovalFailureVerdict
} from '../../../../../../shared/worktree/removal/removal'
import { StructuredSessionTeardownRefusedError } from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import {
  WorkspaceProcessesRefusedError,
  type NestedWorkspaceProcessesRefusal,
  type WorkspaceProcess
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'

/** Refusal reasons come from the thrown error's proof; the message text may quote any marker. */
export function classifyThrownWorktreeRemovalFailure(
  err: unknown,
  error: string,
  attempt: { force: boolean; allowUnverifiedPtyStop: boolean }
): WorktreeRemovalFailureVerdict & {
  workspaceProcesses: WorkspaceProcess[] | null
  workspaceProcessesNested: NestedWorkspaceProcessesRefusal | null
} {
  const sessionRefusal = err instanceof StructuredSessionTeardownRefusedError ? err.data : null
  const processesRefusal = err instanceof WorkspaceProcessesRefusedError ? err.data : null
  return {
    ...classifyWorktreeRemovalFailure(error, attempt, sessionRefusal, processesRefusal !== null),
    workspaceProcesses: processesRefusal?.processes ?? null,
    workspaceProcessesNested: processesRefusal?.nested ?? null
  }
}
