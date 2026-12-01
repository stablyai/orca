import type {
  ActiveRateLimitProvider,
  GatedUsageProvider,
  MuseUsageEnabledResolver,
  ProviderUsagePolicy,
  ProviderUsagePolicyResolver
} from './service-types'

/** Tracks per-provider usage policies, abort signals, and configured-only probe skips. */
export class ProviderUsageGate {
  private museUsageEnabledResolver: MuseUsageEnabledResolver | null = null
  private providerUsagePolicyResolver: ProviderUsagePolicyResolver | null = null
  private readonly abortControllers = new Map<GatedUsageProvider, AbortController>()
  // Avoid repeating credential probes on every focus once a configured-only provider has no saved key.
  private readonly configuredOnlySkipped = new Set<'opencode-go' | 'zcode'>()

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

  markConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): void {
    this.configuredOnlySkipped.add(provider)
  }

  clearConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): void {
    this.configuredOnlySkipped.delete(provider)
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
    policy: ProviderUsagePolicy,
    preSkipped: boolean,
    hasCredential: boolean
  ): boolean {
    if (policy === 'configured-only' && !hasCredential) {
      this.configuredOnlySkipped.add(provider)
      return true
    }
    if (!preSkipped) {
      this.configuredOnlySkipped.delete(provider)
    }
    return preSkipped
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
