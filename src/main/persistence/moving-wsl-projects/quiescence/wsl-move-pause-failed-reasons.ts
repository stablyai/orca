import { splitWorktreeId } from '../../../../shared/worktree/id'

/** The refusal names what stayed awake, since the console is not visible in a packaged build. */
export function wslMovePauseFailedReasons(failedWorktreeIds: readonly string[]): string[] {
  return failedWorktreeIds.map(
    (worktreeId) =>
      `Could not pause the workspace at ${splitWorktreeId(worktreeId)?.worktreePath ?? worktreeId}.`
  )
}
