import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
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
  ['gemini', 'gemini'],
  ['opencode-go', 'opencodeGo'],
  ['kimi', 'kimi'],
  ['minimax', 'minimax'],
  ['grok', 'grok'],
  ['antigravity', 'antigravity'],
  ['cursor', 'cursor'],
  ['copilot', 'copilot'],
  ['zcode', 'zcode'],
  ['muse', 'muse'],
  ['deepseek', 'deepseek']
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

/** Tracks per-provider usage policies, abort signals, and configured-only probe skips. */
export class ProviderUsageGate {
  private paused = false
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

  setPaused(paused: boolean): void {
    this.paused = paused
    if (paused) {
      for (const provider of this.abortControllers.keys()) {
        this.abort(provider)
      }
    }
  }

  isPaused(): boolean {
    return this.paused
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
    nativeChatPreview?: ProviderUsagePolicyContext['nativeChatPreview'],
    explicit = false
  ): ProviderUsagePolicy {
    if ((!explicit && this.paused) || (provider === 'muse' && this.hasDisabledMuseOverride())) {
      return 'disabled'
    }
    return (
      this.providerUsagePolicyResolver?.(provider, { hasPairedViewer, nativeChatPreview }) ??
      'enabled'
    )
  }

  isEnabled(provider: GatedUsageProvider, hasPairedViewer: boolean, explicit = false): boolean {
    return this.getPolicy(provider, hasPairedViewer, undefined, explicit) !== 'disabled'
  }

  isActiveForPolling(provider: ActiveRateLimitProvider, hasPairedViewer: boolean): boolean {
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
    hasCredential: boolean,
    explicit = false
  ): boolean {
    if (
      this.getPolicy(provider, hasPairedViewer, undefined, explicit) === 'configured-only' &&
      !hasCredential
    ) {
      this.configuredOnlySkipped.add(provider)
      return true
    }
    this.configuredOnlySkipped.delete(provider)
    return false
  }

  signal(provider: GatedUsageProvider, explicit = false): AbortSignal {
    if (this.paused && !explicit) {
      return AbortSignal.abort()
    }
    let controller = this.abortControllers.get(provider)
    if (!controller) {
      controller = new AbortController()
      this.abortControllers.set(provider, controller)
    }
    return controller.signal
  }

  captureAllSignals(explicit: boolean): Record<GatedUsageProvider, AbortSignal> {
    return {
      claude: this.signal('claude', explicit),
      codex: this.signal('codex', explicit),
      gemini: this.signal('gemini', explicit),
      'opencode-go': this.signal('opencode-go', explicit),
      kimi: this.signal('kimi', explicit),
      minimax: this.signal('minimax', explicit),
      grok: this.signal('grok', explicit),
      antigravity: this.signal('antigravity', explicit),
      cursor: this.signal('cursor', explicit),
      copilot: this.signal('copilot', explicit),
      zcode: this.signal('zcode', explicit),
      muse: this.signal('muse', explicit),
      deepseek: this.signal('deepseek', explicit)
    }
  }

  fetchSignal(
    provider: GatedUsageProvider,
    cycleSignal: AbortSignal,
    explicit = false
  ): AbortSignal {
    return AbortSignal.any([cycleSignal, this.signal(provider, explicit)])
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
    sharedReEnabled: boolean
    antigravityReEnabled: boolean
    configuredOnlyChanged: boolean
  } {
    const nextState: InternalRateLimitState = { ...state }
    let stateChanged = false
    let sharedReEnabled = false
    let antigravityReEnabled = false
    let configuredOnlyChanged = false

    const markReEnabled = (provider: GatedUsageProvider): void => {
      if (provider === 'antigravity') {
        antigravityReEnabled = true
      } else {
        sharedReEnabled = true
      }
    }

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
      if (provider === 'antigravity' && previousPolicy === 'disabled') {
        antigravityReEnabled = true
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
        if (previousPolicy === 'configured-only') {
          markReEnabled(provider)
        }
      }
      if (
        policy === 'configured-only' &&
        (provider === 'opencode-go' || provider === 'zcode') &&
        this.isConfiguredOnlySkipped(provider)
      ) {
        continue
      }
      if (state[slot] === disabledSnapshot) {
        nextState[slot] = this.takeSuspendedReading(provider)
        stateChanged = true
        markReEnabled(provider)
      }
    }

    return {
      nextState,
      stateChanged,
      reEnabled: sharedReEnabled || antigravityReEnabled,
      sharedReEnabled,
      antigravityReEnabled,
      configuredOnlyChanged
    }
  }
}
