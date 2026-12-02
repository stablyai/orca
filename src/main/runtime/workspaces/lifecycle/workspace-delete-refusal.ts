import {
  hasNestedPreservedBranchesSuffix,
  isWorktreeSessionTeardownRefusal
} from '../../../../shared/worktree/removal/session-teardown-refusal'
import {
  ARCHIVE_HOOK_FAILED_REMOVAL_CODE,
  leadsWithArchiveHookRefusal,
  WorktreeArchiveHookFailedError
} from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import {
  readRelayedWorktreeSessionTeardownRefusalData,
  RecipeWorkspaceRemovalError
} from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'

/** A host refusal is a definite answer even when hook output or a path carries PTY text. */
export function isDefiniteRemovalRefusal(error: Error): boolean {
  if (
    isWorktreeSessionTeardownRefusal(error) ||
    readRelayedWorktreeSessionTeardownRefusalData(error)
  ) {
    return true
  }
  if (error instanceof WorktreeArchiveHookFailedError) {
    return true
  }
  // In-process nested wrapper: a plain Error whose direct cause is the archive refusal it extends.
  if (
    error.cause instanceof WorktreeArchiveHookFailedError &&
    error.message.startsWith(error.cause.message)
  ) {
    return true
  }
  if (!(error instanceof RecipeWorkspaceRemovalError)) {
    return false
  }
  // A recipe guest keeps the archive code, except when its nested wrapper flattened it to runtime_error.
  return (
    error.code === ARCHIVE_HOOK_FAILED_REMOVAL_CODE ||
    (error.code === 'runtime_error' &&
      leadsWithArchiveHookRefusal(error.message) &&
      hasNestedPreservedBranchesSuffix(error.message))
  )
}
