import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import { StructuredSessionTeardownRefusedError } from '../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { WorkspaceProcessesRefusedError } from '../../../../shared/worktree/removal/workspace-processes-refusal'
import { SparsePresetValidationError } from '../../../../shared/worktree/creation/sparse-preset-failure'
import { TerminalSplitOutcomeError } from '../../../../shared/workspace-layout/terminal-topology/terminal-split-outcome'
import { WslHostWindowsDriveRefusalError } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { BranchSwitchCollisionError } from '../../../git/worktrees/checkout/branch-switch-target'
import { BotSessionRefusedError } from '../../../bots/bot-session-refused-error'

type RuntimeErrorWithDetails =
  | BranchSwitchCollisionError
  | TerminalSplitOutcomeError
  | SparsePresetValidationError
  | WslHostWindowsDriveRefusalError
  | StructuredSessionTeardownRefusedError
  | WorkspaceProcessesRefusedError
  | BotSessionRefusedError
  | BotFailureError

/** Errors answered as `runtime_error` whose `data` callers need, such as a refusal's proof. */
export function isRuntimeErrorWithDetails(error: unknown): error is RuntimeErrorWithDetails {
  return (
    error instanceof BranchSwitchCollisionError ||
    error instanceof TerminalSplitOutcomeError ||
    error instanceof SparsePresetValidationError ||
    error instanceof WslHostWindowsDriveRefusalError ||
    error instanceof StructuredSessionTeardownRefusedError ||
    error instanceof WorkspaceProcessesRefusedError ||
    error instanceof BotSessionRefusedError ||
    error instanceof BotFailureError
  )
}
