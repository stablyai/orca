import { access } from 'node:fs/promises'
import { claudeProfileMarkerPath } from '../claude-profile-paths'
import type { ClaudeProfileRouter } from './claude-profile-router'

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/**
 * At startup, re-run setup for every account that finished it once, one at a time, so changes to
 * System default's settings.json reach accounts that are not launched. Others set up on first use.
 */
export async function refreshPreparedClaudeAccounts(
  router: Pick<ClaudeProfileRouter, 'describe' | 'prepareAccount'>,
  accountIds: string[]
): Promise<void> {
  for (const accountId of accountIds) {
    try {
      const profile = router.describe(accountId)
      if ((await exists(claudeProfileMarkerPath(profile))) && (await exists(profile.home))) {
        await router.prepareAccount(accountId)
      }
    } catch (error) {
      console.warn('[claude-profile] Could not refresh a Claude account at startup:', error)
    }
  }
}
