import type {
  CursorAccountStatus,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { SiblingProviderHost } from './sibling-provider-host'

function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  return (
    previousProvenance !== undefined &&
    freshProvenance !== undefined &&
    previousProvenance !== freshProvenance
  )
}

export class CursorUsage {
  // Async Keychain/desktop DB probing belongs in fetch cycles, never synchronous construction.
  authConfigured = false
  statusRevision = 0
  /** The sign-in each explicit reading came from, so panels never reopen credentials. */
  private readonly statuses = new WeakMap<ProviderRateLimits, CursorAccountStatus>()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'networkProxySettings'
      | 'providerUsageAbortSignal'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.host.isProviderUsageEnabled('cursor')) {
      return
    }
    const cursorProviderSignal = this.host.providerUsageAbortSignal('cursor')
    const cursorSignal = options?.force ? signal : AbortSignal.any([signal, cursorProviderSignal])
    const cancelled = () =>
      cursorSignal.aborted || (!options?.force && !this.host.isProviderUsageEnabled('cursor'))
    const [{ readCursorAuthSession }, { fetchCursorRateLimits }, { cursorAccountStatus }] =
      await Promise.all([
        import('../../providers/cursor/cursor-auth'),
        import('../../providers/cursor/cursor-fetcher'),
        import('../../../cursor-accounts/status')
      ])
    if (cancelled()) {
      return
    }
    const previousState = this.host.currentState()
    this.host.updateState({
      ...previousState,
      cursor: this.host.withFetchingStatus(previousState.cursor, 'cursor')
    })

    const authReadResult = await readCursorAuthSession({
      retryLinuxKeyringError: options?.force === true,
      asked: options?.force === true
    })
    if (cancelled()) {
      return
    }
    this.authConfigured = authReadResult.status === 'ok'
    let accountStatus = cursorAccountStatus(authReadResult)
    const cursor = await fetchCursorRateLimits({
      onSessionFallback: (session) => {
        accountStatus = cursorAccountStatus({ status: 'ok', session })
      },
      signal: cursorSignal,
      authReadResult,
      networkProxySettings: this.host.networkProxySettings(),
      retryLinuxKeyringError: options?.force === true,
      asked: options?.force === true
    }).catch((err): ProviderRateLimits => ({
      provider: 'cursor',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (cancelled()) {
      return
    }
    this.host.trackActiveFailureStreak('cursor', cursor)
    const cursorAccountChanged = hasKnownProvenanceChange(previousState.cursor, cursor)
    const reading = cursorAccountChanged
      ? cursor
      : this.host.applyStalePolicy(cursor, previousState.cursor)
    this.statuses.set(reading, accountStatus)
    this.statusRevision += 1
    this.host.updateState({ ...this.host.currentState(), cursor: reading })
  }

  async getAccountStatus(): Promise<CursorAccountStatus | null> {
    // All windows share the status of this reading, even when usage polling is enabled.
    const { cursor } = this.host.currentState()
    const cached = cursor && this.statuses.get(cursor)
    if (cached || !this.host.isProviderUsageEnabled('cursor')) {
      return cached ?? null
    }
    const [{ readCursorAuthSession }, { cursorAccountStatus }] = await Promise.all([
      import('../../providers/cursor/cursor-auth'),
      import('../../../cursor-accounts/status')
    ])
    return cursorAccountStatus(await readCursorAuthSession())
  }
}
