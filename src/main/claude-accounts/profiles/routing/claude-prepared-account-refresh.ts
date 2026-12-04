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
  // Only the pass reads it, so it is cleared when the pass settles.
  private readonly removing = new Set<string>()
  private settled = false
  private stopped = false
  private active: Promise<unknown> = Promise.resolve()

  constructor(private readonly router: Pick<ClaudeProfileRouter, 'describe' | 'prepareAccount'>) {}

  /** Call before deleting an account's folder so this refresh can never recreate it. */
  fence(accountId: string): void {
    if (!this.settled) {
      this.removing.add(accountId)
    }
  }

  /** Starts no further account; resolves when the account in progress finishes. */
  stop(): Promise<void> {
    this.stopped = true
    return this.active.then(
      () => {},
      () => {}
    )
  }

  async run(accountIds: string[]): Promise<void> {
    this.settled = false
    try {
      // One Claude command lookup for the whole pass, not one per account.
      await withCliCommandLookupPass(() => this.refreshEach(accountIds))
    } finally {
      this.settled = true
      this.removing.clear()
    }
  }

  private async refreshEach(accountIds: string[]): Promise<void> {
    for (const accountId of accountIds) {
      if (this.stopped) {
        return
      }
      try {
        const profile = this.router.describe(accountId)
        const prepared =
          (await exists(claudeProfileMarkerPath(profile))) && (await exists(profile.home))
        // Checked after the awaits: prepareAccount registers its setup before yielding, and
        // removal waits for registered setups.
        if (prepared && !this.removing.has(accountId) && !this.stopped) {
          this.active = this.router.prepareAccount(accountId)
          await this.active
        }
      } catch (error) {
        console.warn('[claude-profile] Could not refresh a Claude account at startup:', error)
      }
    }
  }
}
