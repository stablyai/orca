import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { existsSync } from 'node:fs'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { retireClaudeProjectPointer } from './claude-profile-project-pin'
import { reconcileRetiredPointersAgain } from './claude-profile-pointer-refresh'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  waitMs = 5_000
): Promise<void> {
  if (!isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
    const report = await setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
    return
  }
  const refresh = setUp(profile).catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
  })
  await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  // Finished removals: their retired pointers must never be restored, even before settings drop them.
  const removed = new Set<string>()
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    removed: (accountId: string): boolean => removed.has(accountId),
    async remove(
      dataRoot: string,
      accountId: string,
      setups: ReadonlyMap<string, Promise<unknown>>,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      const previous = removals.get(accountId)
      const pendingSetup = setups.get(accountId)
      let restoreFailed = false
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          // Retire first: an open pane whose pointer still names the folder would recreate it. No
          // pane publishes a live pointer while this removal is registered, so once is enough.
          const restore = await retireClaudeProjectPointer(dataRoot, accountId)
          try {
            await removeClaudeAccountFolder(dataRoot, accountId)
            removed.add(accountId)
          } catch (error) {
            // The account stays; its panes refuse until the next refresh writes its checked route.
            try {
              await restore()
            } catch (restoreError) {
              restoreFailed = true
              console.warn(
                '[claude-profile] Could not restore a pinned account pointer:',
                restoreError
              )
            }
            throw error
          }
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
        // Only once unregistered: reconciliation skips an account whose removal is still running.
        if (restoreFailed) {
          reconcileRetiredPointersAgain()
        }
      }
    }
  }
}

/** Prepares the agent view of a set-up account and logs an incomplete setup. */
export async function finishClaudeProfileSetup(
  dataRoot: string,
  home: string,
  report: ClaudeProfileSetupReport
): Promise<void> {
  if (report.outcome === 'prepared') {
    await getClaudeAgentViewService(dataRoot).prepareProfile(home)
  }
  if (report.outcome === 'refused' || report.warnings.length > 0) {
    console.warn('[claude-profile] Account setup was incomplete:', report)
  }
}
