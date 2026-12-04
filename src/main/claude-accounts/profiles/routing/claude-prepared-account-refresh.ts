import { access } from 'node:fs/promises'
import { claudeProfileMarkerPath } from '../claude-profile-paths'
import type { ClaudeProfileRouter } from './claude-profile-router'
import { withCliCommandLookupPass } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/**
 * At startup, re-run setup for every account that finished it once, one at a time, so changes to
 * System default's settings.json reach accounts that are not launched. Others set up on first use.
 */
export class ClaudePreparedAccountRefresh {
  private readonly removing = new Set<string>()

  constructor(private readonly router: Pick<ClaudeProfileRouter, 'describe' | 'prepareAccount'>) {}

  /** Call before deleting an account's folder so this refresh can never recreate it. */
  fence(accountId: string): void {
    this.removing.add(accountId)
  }

  run(accountIds: string[]): Promise<void> {
    // One Claude command lookup for the whole pass, not one per account.
    return withCliCommandLookupPass(() => this.refreshEach(accountIds))
  }

  private async refreshEach(accountIds: string[]): Promise<void> {
    for (const accountId of accountIds) {
      try {
        const profile = this.router.describe(accountId)
        const prepared =
          (await exists(claudeProfileMarkerPath(profile))) && (await exists(profile.home))
        // Checked after the awaits: prepareAccount registers its setup before yielding, and
        // removal waits for registered setups.
        if (prepared && !this.removing.has(accountId)) {
          await this.router.prepareAccount(accountId)
        }
      } catch (error) {
        console.warn('[claude-profile] Could not refresh a Claude account at startup:', error)
      }
    }
  }
}
