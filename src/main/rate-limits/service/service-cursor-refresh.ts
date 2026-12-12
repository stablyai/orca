import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CursorKeychainPrompt } from '../providers/cursor/cursor-keychain-prompt'
import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'

export abstract class RateLimitServiceCursorRefresh extends RateLimitServiceInactiveAccounts {
  protected cursorRefresh?: Promise<RateLimitState>

  refreshCursor = async (options?: { desktopPrompt: boolean }): Promise<RateLimitState> => {
    if (!options?.desktopPrompt) {
      await this.fetchCursorOnly({ force: true })
      return this.getState()
    }
    if (this.cursorRefresh) {
      return this.cursorRefresh
    }
    const flight = this.runWithFetchAbortSignal(async (signal) => {
      const prompt = new CursorKeychainPrompt(signal)
      try {
        const { readCursorAuthSession } = await import('../providers/cursor/cursor-auth')
        await readCursorAuthSession({ prompt })
      } catch {
        // The queued cycle reselects the current account and reports errors.
      }
    }).then(async (signal) => {
      if (!signal.aborted && !this.publicationStopped) {
        await this.fetchCursorOnly({ force: true })
      }
      return this.getState()
    })
    this.cursorRefresh = flight
    try {
      return await flight
    } finally {
      if (this.cursorRefresh === flight) {
        this.cursorRefresh = undefined
      }
    }
  }
}
