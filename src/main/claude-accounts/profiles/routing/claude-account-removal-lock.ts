import { join } from 'node:path'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { CLAUDE_BOUND_POINTER_REFUSED, claudeBoundPointerPath } from '../claude-profile-paths'
import { refuseExistingClaudeBoundPointer, updateClaudeBoundPointer } from './claude-bound-pointer'
import { claudeAccountBindingUnavailable } from './claude-profile-launch-errors'

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock(isSaved: (accountId: string) => boolean) {
  const removals = new Map<string, Promise<void>>()
  // Why kept: a setup queued before the removal may only start once it has ended. Ids are random
  // UUIDs, so a new sign-in never reuses one.
  const deleted = new Set<string>()
  return {
    pending: (accountId: string): boolean => removals.has(accountId),
    /** Waits for a pending removal and throws if one removed the account; a failed one keeps it. */
    async settle(accountId: string): Promise<void> {
      await removals.get(accountId)?.catch(() => {})
      if (deleted.has(accountId) && !isSaved(accountId)) {
        throw claudeAccountBindingUnavailable()
      }
    },
    async remove(
      dataRoot: string,
      accountId: string,
      keepHistory: boolean,
      pendingSetup: Promise<unknown> | undefined,
      homesCache: { invalidateAccountHomes: () => void },
      onDeleted?: () => void
    ): Promise<void> {
      const previous = removals.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          // Open terminals of projects bound to it refuse `claude` instead of recreating it. First,
          // so a pointer that cannot be written stops the removal while the account is intact.
          const pointer = claudeBoundPointerPath(join(dataRoot, 'claude-profiles'), accountId)
          const pointed = await updateClaudeBoundPointer(pointer, (current) =>
            current === null ? null : CLAUDE_BOUND_POINTER_REFUSED
          )
          try {
            await removeClaudeAccountFolder(dataRoot, accountId, keepHistory)
          } catch (error) {
            if (pointed) {
              await updateClaudeBoundPointer(pointer, () => pointed).catch(() => null)
            }
            throw error
          }
          deleted.add(accountId)
          // Again, for a setup that ended with the folder still there and put its address back.
          await refuseExistingClaudeBoundPointer(pointer).catch((error: unknown) => {
            console.warn('[claude-profile] Could not refuse the removed Claude account:', error)
          })
          // Inside the lock, so a waiting setup sees the account gone and never recreates its folder.
          onDeleted?.()
        } finally {
          homesCache.invalidateAccountHomes()
        }
      })()
      removals.set(accountId, run)
      try {
        await run
      } finally {
        if (removals.get(accountId) === run) {
          removals.delete(accountId)
        }
      }
    }
  }
}
