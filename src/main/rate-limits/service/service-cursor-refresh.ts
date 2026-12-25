import type {
  CursorAccountStatus,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CursorKeychainPrompt } from '../providers/cursor/cursor-keychain-prompt'
import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'

export abstract class RateLimitServiceCursorRefresh extends RateLimitServiceInactiveAccounts {
  protected cursorRefresh?: Promise<RateLimitState>

  async getCursorAccountStatus(): Promise<CursorAccountStatus | null> {
    // All windows share the status of this reading, even when usage polling is enabled.
    const cached = this.state.cursor && this.cursorStatuses.get(this.state.cursor)
    if (cached || !this.isProviderUsageEnabled('cursor')) {
      return cached ?? null
    }
    const [{ readCursorAuthSession }, { cursorAccountStatus }] = await Promise.all([
      import('../providers/cursor/cursor-auth'),
      import('../../cursor-accounts/status')
    ])
    return cursorAccountStatus(await readCursorAuthSession())
  }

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
