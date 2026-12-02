import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { isArchiveHookRefusal } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'
import {
  classifyWorktreeForceDeleteReason,
  getLockedWorktreeRemovalReason,
  isLockedWorktreeRemovalError
} from '../../../../../../shared/worktree/removal/removal'
import { readWorktreeSessionTeardownRefusal } from '../../../../../../shared/worktree/removal/session-teardown-refusal'
import type { WorktreeRemovalFailure } from './worktree-delete-state-types'

function readDisplayText(error: unknown): string {
  return readIpcErrorDetail(error) ?? (error instanceof Error ? error.message : String(error))
}

/** The one archive decision; unwraps the Electron wrapper before the producer-leading check. */
export function readWorktreeArchiveRefusal(error: unknown): boolean {
  return isArchiveHookRefusal(error, readDisplayText(error))
}

/** A host's definite refusal: never send it to listing-based reply-loss settlement. */
export function isDefiniteWorktreeRemovalRefusal(error: unknown, worktreeId: string): boolean {
  return (
    readWorktreeSessionTeardownRefusal(error, worktreeId) !== null ||
    readWorktreeArchiveRefusal(error)
  )
}

/** One verdict per attempt, shared by the store row, the toast and the result. */
export function resolveWorktreeRemovalFailure(
  error: unknown,
  worktreeId: string,
  policy: { force: boolean | undefined; allowUnverifiedPtyStop: boolean }
): { text: string; failure: WorktreeRemovalFailure } {
  const session = readWorktreeSessionTeardownRefusal(error, worktreeId)
  // The validated refusal keeps the host's raw message: it never carries an IPC wrapper, and
  // display unwrapping could alter wrapper-shaped text inside the checkout path.
  const text = session && error instanceof Error ? error.message : readDisplayText(error)
  const archiveRefusal = !session && isArchiveHookRefusal(error, text)
  const forceDeleteReason = classifyWorktreeForceDeleteReason(
    text,
    policy.force,
    policy.allowUnverifiedPtyStop,
    { sessionRefusal: session !== null, archiveRefusal }
  )
  const locked = !session && !archiveRefusal && isLockedWorktreeRemovalError(text)
  return {
    text,
    failure: {
      canForceDelete: forceDeleteReason !== null,
      forceDeleteReason,
      sessionRefusal: session !== null,
      ...(session && forceDeleteReason === 'running-agent-session'
        ? { sessionObservation: session.observation }
        : {}),
      canWaiveArchiveHook: archiveRefusal,
      lockReason: locked ? getLockedWorktreeRemovalReason(text) : null
    }
  }
}
