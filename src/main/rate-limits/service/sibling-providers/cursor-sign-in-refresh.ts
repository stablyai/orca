import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CursorKeychainPrompt } from '../../providers/cursor/cursor-keychain-prompt'

/** A person's Cursor refresh; only one may ask for the Keychain at a time. */
export class CursorSignInRefresh {
  private flight?: Promise<RateLimitState>

  constructor(
    private readonly host: {
      fetchCursor: () => Promise<void>
      getState: () => Promise<RateLimitState>
      isStopped: () => boolean
      runWithFetchAbortSignal: (
        cycle: (signal: AbortSignal) => Promise<void>
      ) => Promise<AbortSignal>
    }
  ) {}

  async refresh(options?: { desktopPrompt: boolean }): Promise<RateLimitState> {
    if (!options?.desktopPrompt) {
      await this.host.fetchCursor()
      return this.host.getState()
    }
    if (this.flight) {
      return this.flight
    }
    const flight = this.host
      .runWithFetchAbortSignal(async (signal) => {
        const prompt = new CursorKeychainPrompt(signal)
        // The queued cycle reselects the current account and reports errors.
        await import('../../providers/cursor/cursor-auth')
          .then(({ readCursorAuthSession }) => readCursorAuthSession({ prompt }))
          .catch(() => {})
      })
      .then(async (signal) => {
        if (!signal.aborted && !this.host.isStopped()) {
          await this.host.fetchCursor()
        }
        return this.host.getState()
      })
    this.flight = flight
    try {
      return await flight
    } finally {
      if (this.flight === flight) {
        this.flight = undefined
      }
    }
  }

  forget(): void {
    this.flight = undefined
  }
}
