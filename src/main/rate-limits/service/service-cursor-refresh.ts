import { MIN_REFETCH_MS } from './service-types'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CursorKeychainPrompt } from '../providers/cursor/cursor-keychain-prompt'
import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'

export abstract class RateLimitServiceCursorRefresh extends RateLimitServiceInactiveAccounts {
  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY

  refreshOnOwnerReturn(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastOwnerReturnAt
    // Admit and restamp after a backward clock change.
    if (elapsed >= 0 && elapsed < MIN_REFETCH_MS) {
      return Promise.resolve()
    }
    this.lastOwnerReturnAt = now
    return this.refreshIfWatched()
  }

  async refreshDeepSeek(): Promise<RateLimitState> {
    await this.fetchDeepSeekOnly({ force: true })
    return this.getState()
  }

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
      // The queued cycle reselects the current account and reports errors.
      await import('../providers/cursor/cursor-auth')
        .then(({ readCursorAuthSession }) => readCursorAuthSession({ prompt }))
        .catch(() => {})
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
