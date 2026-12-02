import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { COPILOT_AIC_BUCKET_NAME } from '../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type {
  ActiveRateLimitProvider,
  GatedUsageProvider,
  InternalRateLimitState,
  MuseUsageEnabledResolver,
  OpenCodeGoResolvedConfig,
  ProviderUsagePolicy,
  ProviderUsagePolicyContext,
  ProviderUsagePolicyResolver,
  ZcodePlanResolvedConfig
} from './service-types'

export const GATED_PROVIDER_STATE_SLOTS: readonly (readonly [
  GatedUsageProvider,
  keyof InternalRateLimitState
])[] = [
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['opencode-go', 'opencodeGo'],
  ['minimax', 'minimax'],
  ['grok', 'grok'],
  ['antigravity', 'antigravity'],
  ['cursor', 'cursor'],
  ['zcode', 'zcode'],
  ['muse', 'muse'],
  ['copilot', 'copilot']
]

export function hasOpenCodeGoConfiguredCredential(config: OpenCodeGoResolvedConfig): boolean {
  return (
    Boolean(config.sessionCookie.trim()) ||
    Boolean(config.apiKey.trim()) ||
    config.apiKeyError !== null ||
    config.apiKeyReadSkipped
  )
}

export function hasZcodeConfiguredCredential(result: ZcodePlanResolvedConfig): boolean {
  return Boolean(result.config.apiKey) || result.error !== null
}

/** Kept windows are not this account's confirmed remaining credits. */
function markCopilotUnconfirmed(reading: ProviderRateLimits): ProviderRateLimits {
  return {
    ...reading,
    usageMetadata: {
      ...reading.usageMetadata,
      copilotLogin: undefined,
      copilotUnconfirmed: true
    }
  }
}

/** A reset that has arrived is not a current window. A missing reset stays current. */
function currentWindow(
  window: ProviderRateLimits['session'],
  now: number
): ProviderRateLimits['session'] {
  return window && (typeof window.resetsAt !== 'number' || window.resetsAt > now) ? window : null
}

/**
 * The restored chip is unconfirmed, so the AIC bucket and its session numbers do not come back.
 * A separate Chat or completions window stays when its own reset is still ahead.
 */
function restoredCopilotReading(
  saved: ProviderRateLimits | null,
  now: number
): ProviderRateLimits | null {
  if (!saved) {
    return null
  }
  const buckets = saved.buckets?.filter(
    (bucket) =>
      bucket.name !== COPILOT_AIC_BUCKET_NAME &&
      (typeof bucket.resetsAt !== 'number' || bucket.resetsAt > now)
  )
  const weekly = currentWindow(saved.weekly, now)
  if (!weekly && !buckets?.length) {
    return markCopilotUnconfirmed({
      ...saved,
      session: null,
      weekly: null,
      buckets: undefined,
      status: 'unavailable',
      error: null
    })
  }
  return markCopilotUnconfirmed({
    ...saved,
    session: null,
    weekly,
    ...(buckets?.length ? { buckets } : { buckets: undefined })
  })
}

/** Tracks per-provider usage policies, abort signals, and configured-only probe skips. */
export class ProviderUsageGate {
  private museUsageEnabledResolver: MuseUsageEnabledResolver | null = null
  private providerUsagePolicyResolver: ProviderUsagePolicyResolver | null = null
  private readonly abortControllers = new Map<GatedUsageProvider, AbortController>()
  // Avoid repeating credential probes on every focus once a configured-only provider has no saved key.
  private readonly configuredOnlySkipped = new Set<'opencode-go' | 'zcode'>()
  // Keep settled readings across hide/disconnect so quick paired reconnects honor MIN_REFETCH_MS.
  private readonly suspendedReadings = new Map<GatedUsageProvider, ProviderRateLimits>()
  private readonly lastPolicies = new Map<GatedUsageProvider, ProviderUsagePolicy>()

  recordPolicyTransition(
    provider: GatedUsageProvider,
    next: ProviderUsagePolicy
  ): ProviderUsagePolicy | undefined {
    const previous = this.lastPolicies.get(provider)
    this.lastPolicies.set(provider, next)
    return previous
  }

  setMuseUsageEnabledResolver(resolver: MuseUsageEnabledResolver): void {
    this.museUsageEnabledResolver = resolver
  }

  hasDisabledMuseOverride(): boolean {
    return Boolean(this.museUsageEnabledResolver && !this.museUsageEnabledResolver())
  }

  setProviderUsagePolicyResolver(resolver: ProviderUsagePolicyResolver): void {
    this.providerUsagePolicyResolver = resolver
  }

  getPolicy(
    provider: GatedUsageProvider,
    hasPairedViewer: boolean,
    nativeChatPreview?: ProviderUsagePolicyContext['nativeChatPreview']
  ): ProviderUsagePolicy {
    if (provider === 'muse' && this.hasDisabledMuseOverride()) {
      return 'disabled'
    }
    return (
      this.providerUsagePolicyResolver?.(provider, { hasPairedViewer, nativeChatPreview }) ??
      'enabled'
    )
  }

  isEnabled(provider: GatedUsageProvider, hasPairedViewer: boolean): boolean {
    return this.getPolicy(provider, hasPairedViewer) !== 'disabled'
  }

  isActiveForPolling(provider: ActiveRateLimitProvider, hasPairedViewer: boolean): boolean {
    if (provider === 'kimi') {
      return true
    }
    const policy = this.getPolicy(provider, hasPairedViewer)
    if (policy === 'disabled') {
      return false
    }
    if (
      policy === 'configured-only' &&
      (provider === 'opencode-go' || provider === 'zcode') &&
      this.configuredOnlySkipped.has(provider)
    ) {
      return false
    }
    return true
  }

  isConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): boolean {
    return this.configuredOnlySkipped.has(provider)
  }

  clearConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): void {
    this.configuredOnlySkipped.delete(provider)
  }

  suspendReading(provider: GatedUsageProvider, reading: ProviderRateLimits | null): void {
    if (reading && reading.updatedAt > 0 && reading.status !== 'fetching') {
      this.suspendedReadings.set(provider, reading)
    }
  }

  peekSuspendedReading(provider: GatedUsageProvider): ProviderRateLimits | null {
    return this.suspendedReadings.get(provider) ?? null
  }

  takeSuspendedReading(provider: GatedUsageProvider): ProviderRateLimits | null {
    const saved = this.suspendedReadings.get(provider) ?? null
    this.suspendedReadings.delete(provider)
    return saved
  }

  clearSuspendedReading(provider: GatedUsageProvider): void {
    this.suspendedReadings.delete(provider)
  }

  isConfiguredOnlyPreSkipped(
    provider: 'opencode-go' | 'zcode',
    policy: ProviderUsagePolicy,
    force?: boolean
  ): boolean {
    return (
      policy === 'disabled' ||
      (!force && policy === 'configured-only' && this.configuredOnlySkipped.has(provider))
    )
  }

  settleConfiguredOnlySkip(
    provider: 'opencode-go' | 'zcode',
    hasPairedViewer: boolean,
    hasCredential: boolean
  ): boolean {
    if (this.getPolicy(provider, hasPairedViewer) === 'configured-only' && !hasCredential) {
      this.configuredOnlySkipped.add(provider)
      return true
    }
    this.configuredOnlySkipped.delete(provider)
    return false
  }

  signal(provider: GatedUsageProvider): AbortSignal {
    let controller = this.abortControllers.get(provider)
    if (!controller) {
      controller = new AbortController()
      this.abortControllers.set(provider, controller)
    }
    return controller.signal
  }

  captureAllSignals(): Record<GatedUsageProvider, AbortSignal> {
    return {
      claude: this.signal('claude'),
      codex: this.signal('codex'),
      'opencode-go': this.signal('opencode-go'),
      minimax: this.signal('minimax'),
      grok: this.signal('grok'),
      antigravity: this.signal('antigravity'),
      cursor: this.signal('cursor'),
      zcode: this.signal('zcode'),
      muse: this.signal('muse'),
      copilot: this.signal('copilot')
    }
  }

  fetchSignal(provider: GatedUsageProvider, cycleSignal: AbortSignal): AbortSignal {
    return AbortSignal.any([cycleSignal, this.signal(provider)])
  }

  abort(provider: GatedUsageProvider): void {
    const controller = this.abortControllers.get(provider)
    if (controller) {
      controller.abort()
    }
    this.abortControllers.set(provider, new AbortController())
  }

  reconcileState(
    state: InternalRateLimitState,
    hasPairedViewer: boolean,
    onDisabled: (provider: GatedUsageProvider) => void
  ): {
    nextState: InternalRateLimitState
    stateChanged: boolean
    reEnabled: boolean
    configuredOnlyChanged: boolean
  } {
    const nextState: InternalRateLimitState = { ...state }
    let stateChanged = false
    let reEnabled = false
    let configuredOnlyChanged = false

    for (const [provider, slot] of GATED_PROVIDER_STATE_SLOTS) {
      const policy = this.getPolicy(provider, hasPairedViewer)
      const previousPolicy = this.recordPolicyTransition(provider, policy)
      const disabledSnapshot = providerDisabledUsageSnapshot(provider)
      if (policy === 'disabled') {
        if (previousPolicy !== 'disabled') {
          this.suspendReading(provider, state[slot])
          this.abort(provider)
          onDisabled(provider)
          if (state[slot] !== disabledSnapshot) {
            nextState[slot] = disabledSnapshot
            stateChanged = true
          }
        }
        continue
      }
      if (policy === 'configured-only' && previousPolicy === 'enabled') {
        this.abort(provider)
        configuredOnlyChanged = true
        if (state[slot]?.status === 'fetching') {
          nextState[slot] = disabledSnapshot
          stateChanged = true
        }
      }
      if (policy === 'enabled' && (provider === 'opencode-go' || provider === 'zcode')) {
        this.clearConfiguredOnlySkipped(provider)
        reEnabled ||= previousPolicy === 'configured-only'
      }
      if (
        policy === 'configured-only' &&
        (provider === 'opencode-go' || provider === 'zcode') &&
        this.isConfiguredOnlySkipped(provider)
      ) {
        continue
      }
      if (state[slot] === disabledSnapshot) {
        const restored = this.takeSuspendedReading(provider)
        nextState[slot] =
          provider === 'copilot' ? restoredCopilotReading(restored, Date.now()) : restored
        stateChanged = true
        reEnabled = true
      }
    }

    return { nextState, stateChanged, reEnabled, configuredOnlyChanged }
  }
}
