import { cleanupCompanionMembersForWorktree } from './project-worktree-companion-cleanup'

/** Rolls back a failed create: nested members first, then the anchor, then the rest. Keeps the anchor when nested cleanup fails. */
export async function rollbackCreatedCompanionMembers(
  args: Parameters<typeof cleanupCompanionMembersForWorktree>[0] & {
    removeAnchor: () => Promise<unknown>
  }
): Promise<void> {
  const { removeAnchor, ...cleanupArgs } = args
  try {
    await cleanupCompanionMembersForWorktree({ ...cleanupArgs, nestedOnly: true })
  } catch (error) {
    // Why: removing the anchor would delete nested checkouts whose git registrations survive; the pending manifest lets a retry finish.
    console.warn(
      '[worktree-create] nested companion cleanup failed; keeping anchor checkout',
      error
    )
    return
  }
  await removeAnchor().catch(() => undefined)
  await cleanupCompanionMembersForWorktree(cleanupArgs).catch(() => undefined)
}
