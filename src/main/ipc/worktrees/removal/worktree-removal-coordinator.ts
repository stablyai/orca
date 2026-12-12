import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'

export type WorktreeRemovalInFlight = {
  optionsKey: string
  promise: Promise<RemoveWorktreeResult>
}

export function getWorktreeRemovalOptionsKey(
  args: Pick<
    RemoveWorktreeArgs,
    | 'force'
    | 'allowUnverifiedPtyStop'
    | 'skipArchive'
    | 'allowFailedArchiveHook'
    | 'approvedNestedWorktrees'
    | 'expectedCheckout'
    | 'requireMissingCheckout'
    | 'checkWorkspaceProcesses'
    | 'stopWorkspaceProcesses'
  >
): string {
  const forceKey = args.force === true ? 'force' : 'normal'
  const archiveKey = args.skipArchive === true ? 'skip-archive' : 'run-archive'
  // Explicit PTY-stop waivers must retry instead of joining the strict attempt that just refused.
  const ptyKey = args.allowUnverifiedPtyStop === true ? 'allow-unverified-pty' : 'require-pty-stop'
  // Failed-hook waivers likewise require a separate attempt from strict removal.
  const archiveFailureKey =
    args.allowFailedArchiveHook === true ? 'allow-failed-archive' : 'require-archive'
  const missingKey = args.requireMissingCheckout === true ? ':require-missing' : ''
  const checkoutKey =
    args.approvedNestedWorktrees || args.expectedCheckout
      ? `:${JSON.stringify([args.approvedNestedWorktrees, args.expectedCheckout])}`
      : ''
  // Consent to stop workspace processes must not join the attempt that refused over them.
  const processesKey = `${args.checkWorkspaceProcesses ? ':check-processes' : ''}${args.stopWorkspaceProcesses ? `:stop-processes:${JSON.stringify(args.stopWorkspaceProcesses)}` : ''}`
  return `${forceKey}:${archiveKey}:${ptyKey}:${archiveFailureKey}${missingKey}${processesKey}${checkoutKey}`
}

export function getWorktreeRemovalInFlightKey(
  worktreeId: string,
  hostId?: ExecutionHostId
): string {
  return `${hostId ?? ''}\0${worktreeId}`
}
