import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ActiveRateLimitProvider,
  GatedUsageProvider,
  MiniMaxResolvedConfig,
  MuseUsageEnabledResolver,
  OpenCodeGoResolvedConfig,
  ProviderUsagePolicy,
  ProviderUsagePolicyResolver,
  ZcodePlanResolvedConfig
} from './service-types'

export function hasOpenCodeGoConfiguredCredential(config: OpenCodeGoResolvedConfig): boolean {
  return (
    Boolean(config.sessionCookie.trim()) ||
    Boolean(config.apiKey.trim()) ||
    config.apiKeyError !== null ||
    config.apiKeyReadSkipped
  )
}

export function hasMiniMaxConfiguredCredential(result: MiniMaxResolvedConfig): boolean {
  return (
    Boolean(result.config.sessionCookie.trim()) ||
    Boolean(result.config.apiKey.trim()) ||
    result.error !== null
  )
}

export function hasZcodeConfiguredCredential(result: ZcodePlanResolvedConfig): boolean {
  return Boolean(result.config.apiKey) || result.error !== null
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

  setMuseUsageEnabledResolver(resolver: MuseUsageEnabledResolver): void {
    this.museUsageEnabledResolver = resolver
  }

  hasDisabledMuseOverride(): boolean {
    return Boolean(this.museUsageEnabledResolver && !this.museUsageEnabledResolver())
  }

  setProviderUsagePolicyResolver(resolver: ProviderUsagePolicyResolver): void {
    this.providerUsagePolicyResolver = resolver
  }

  getPolicy(provider: GatedUsageProvider, hasPairedViewer: boolean): ProviderUsagePolicy {
    if (provider === 'muse' && this.hasDisabledMuseOverride()) {
      return 'disabled'
    }
    return this.providerUsagePolicyResolver?.(provider, { hasPairedViewer }) ?? 'enabled'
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

  resolveCycleConfiguredOnly(
    provider: 'opencode-go' | 'zcode',
    hasPairedViewer: boolean,
    force: boolean
  ): { raw: ProviderUsagePolicy; effective: ProviderUsagePolicy; preSkipped: boolean } {
    const raw = this.getPolicy(provider, hasPairedViewer)
    const effective = force && raw === 'disabled' ? 'configured-only' : raw
    return {
      raw,
      effective,
      preSkipped: this.isConfiguredOnlyPreSkipped(provider, effective, force)
    }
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
    cycle: { raw: ProviderUsagePolicy; effective: ProviderUsagePolicy; preSkipped: boolean },
    hasCredential: boolean
  ): boolean {
    if (cycle.raw === 'disabled') {
      return !hasCredential
    }
    if (cycle.effective === 'configured-only' && !hasCredential) {
      this.configuredOnlySkipped.add(provider)
      return true
    }
    if (!cycle.preSkipped) {
      this.configuredOnlySkipped.delete(provider)
    }
    return cycle.preSkipped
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
      cursor: this.signal('cursor'),
      zcode: this.signal('zcode'),
      muse: this.signal('muse')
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
}
