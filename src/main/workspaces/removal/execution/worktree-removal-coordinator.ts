import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { RemoveWorktreeArgs } from './worktree-removal-request'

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
    | 'approvedArchiveHash'
    | 'allowFailedArchiveHook'
    | 'approvedNestedWorktrees'
    | 'expectedCheckout'
    | 'shownCheckoutId'
    | 'requireMissingCheckout'
  >
): string {
  const forceKey = args.force === true ? 'force' : 'normal'
  const archiveKey =
    args.skipArchive === true ? 'skip-archive' : `run-archive=${args.approvedArchiveHash ?? ''}`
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
  // A nested delete checks its reviewed plan instead of this id.
  const shownKey =
    args.shownCheckoutId && !args.approvedNestedWorktrees
      ? `:shown=${JSON.stringify(args.shownCheckoutId)}`
      : ''
  return `${forceKey}:${archiveKey}:${ptyKey}:${archiveFailureKey}${missingKey}${checkoutKey}${shownKey}`
}

export function getWorktreeRemovalInFlightKey(
  worktreeId: string,
  hostId?: ExecutionHostId
): string {
  return `${hostId ?? ''}\0${worktreeId}`
}

// Removal/forget ref deletes use packed-refs locks; idle maintenance needs this process-wide registry to avoid racing them.
let activeWorktreeRemovals: ReadonlyMap<string, WorktreeRemovalInFlight> | null = null

export function createWorktreeRemovalRegistry(): Map<string, WorktreeRemovalInFlight> {
  const registry = new Map<string, WorktreeRemovalInFlight>()
  activeWorktreeRemovals = registry
  return registry
}

export function hasWorktreeRemovalsInFlight(): boolean {
  return (activeWorktreeRemovals?.size ?? 0) > 0
}
