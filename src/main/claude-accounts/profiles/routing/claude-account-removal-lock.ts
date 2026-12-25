import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { CLAUDE_BOUND_POINTER_REFUSED, claudeBoundPointerPath } from '../claude-profile-paths'
import { claudeAccountBindingUnavailable } from './claude-profile-launch-errors'

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock(isSaved: (accountId: string) => boolean) {
  const removals = new Map<string, Promise<void>>()
  return {
    pending: (accountId: string): boolean => removals.has(accountId),
    /** Waits for a pending removal and throws if it removed the account; a failed one keeps it. */
    async settle(accountId: string): Promise<void> {
      const removal = removals.get(accountId)
      if (!removal) {
        return
      }
      await removal.catch(() => {})
      if (!isSaved(accountId)) {
        throw claudeAccountBindingUnavailable()
      }
    },
    async remove(
      dataRoot: string,
      accountId: string,
      pendingSetup: Promise<unknown> | undefined,
      homesCache: { invalidateAccountHomes: () => void },
      onDeleted?: () => void
    ): Promise<void> {
      const previous = removals.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          await removeClaudeAccountFolder(dataRoot, accountId)
          // Open terminals of projects bound to it refuse `claude` instead of recreating it.
          const bound = claudeBoundPointerPath(join(dataRoot, 'claude-profiles'), accountId)
          if (existsSync(bound)) {
            writeFileAtomically(bound, CLAUDE_BOUND_POINTER_REFUSED, { mode: 0o600 })
          }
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
