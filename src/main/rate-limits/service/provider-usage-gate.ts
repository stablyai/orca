import { isUnattributedAntigravityReading } from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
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
  ['deepseek', 'deepseek'],
  ['codebuddy', 'codebuddy'],
  ['mistral-vibe', 'mistralVibe']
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
  /** Paired clients streaming usage (accounts.subscribe); headless hosts have no window to watch. */
  viewers = 0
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

  getPolicy(provider: GatedUsageProvider): ProviderUsagePolicy {
    return this.resolvePolicy(provider, { hasPairedViewer: this.viewers > 0 })
  }

  /** Whether a native chat may preview this provider's accounts with nobody watching usage. */
  isEnabledForPreview(provider: GatedUsageProvider): boolean {
    return (
      this.resolvePolicy(provider, { hasPairedViewer: false, nativeChatPreview: true }) !==
      'disabled'
    )
  }

  private resolvePolicy(
    provider: GatedUsageProvider,
    context: ProviderUsagePolicyContext
  ): ProviderUsagePolicy {
    if (provider === 'muse' && this.hasDisabledMuseOverride()) {
      return 'disabled'
    }
    return this.providerUsagePolicyResolver?.(provider, context) ?? 'enabled'
  }

  isEnabled(provider: GatedUsageProvider): boolean {
    return this.getPolicy(provider) !== 'disabled'
  }

  isActiveForPolling(provider: ActiveRateLimitProvider): boolean {
    const policy = this.getPolicy(provider)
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

  /** Skipped now for a missing credential, as opposed to turned off. */
  isMissingCredentialSkip(provider: 'opencode-go' | 'zcode'): boolean {
    return (
      this.configuredOnlySkipped.has(provider) && this.getPolicy(provider) === 'configured-only'
    )
  }

  isConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): boolean {
    return this.configuredOnlySkipped.has(provider)
  }

  clearConfiguredOnlySkipped(provider: 'opencode-go' | 'zcode'): void {
    this.configuredOnlySkipped.delete(provider)
  }

  suspendReading(provider: GatedUsageProvider, reading: ProviderRateLimits | null): void {
    if (
      reading &&
      reading.updatedAt > 0 &&
      reading.status !== 'fetching' &&
      !isUnattributedAntigravityReading(reading)
    ) {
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

  settleConfiguredOnlySkip(provider: 'opencode-go' | 'zcode', hasCredential: boolean): boolean {
    if (this.getPolicy(provider) === 'configured-only' && !hasCredential) {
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
      gemini: this.signal('gemini'),
      'opencode-go': this.signal('opencode-go'),
      kimi: this.signal('kimi'),
      minimax: this.signal('minimax'),
      grok: this.signal('grok'),
      antigravity: this.signal('antigravity'),
      cursor: this.signal('cursor'),
      copilot: this.signal('copilot'),
      zcode: this.signal('zcode'),
      muse: this.signal('muse'),
      deepseek: this.signal('deepseek'),
      codebuddy: this.signal('codebuddy'),
      'mistral-vibe': this.signal('mistral-vibe')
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
    onDisabled: (provider: GatedUsageProvider) => void
  ): {
    nextState: InternalRateLimitState
    stateChanged: boolean
    reEnabled: boolean
    sharedReEnabled: boolean
    antigravityReEnabled: boolean
    codebuddyReEnabled: boolean
    kimiReEnabled: boolean
    configuredOnlyChanged: boolean
  } {
    const nextState: InternalRateLimitState = { ...state }
    let stateChanged = false
    let sharedReEnabled = false
    let antigravityReEnabled = false
    let codebuddyReEnabled = false
    let kimiReEnabled = false
    let configuredOnlyChanged = false

    const markReEnabled = (provider: GatedUsageProvider): void => {
      if (provider === 'antigravity') {
        antigravityReEnabled = true
      } else if (provider === 'codebuddy') {
        codebuddyReEnabled = true
      } else if (provider === 'kimi') {
        kimiReEnabled = true
      } else {
        sharedReEnabled = true
      }
    }

    for (const [provider, slot] of GATED_PROVIDER_STATE_SLOTS) {
      const policy = this.getPolicy(provider)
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
        this.isConfiguredOnlySkipped(provider) &&
        !(state[slot] === disabledSnapshot && this.peekSuspendedReading(provider))
      ) {
        continue
      }
      if (state[slot] === disabledSnapshot) {
        if (provider === 'codebuddy') {
          // A suspended CodeBuddy reading carries no proof of which CLI login owns it, so
          // re-enable starts empty and the resume read refills the slot from the current login.
          this.clearSuspendedReading(provider)
          nextState[slot] = null
        } else {
          nextState[slot] = this.takeSuspendedReading(provider)
        }
        stateChanged = true
        markReEnabled(provider)
      }
    }

    return {
      nextState,
      stateChanged,
      reEnabled: sharedReEnabled || antigravityReEnabled || codebuddyReEnabled || kimiReEnabled,
      sharedReEnabled,
      antigravityReEnabled,
      codebuddyReEnabled,
      kimiReEnabled,
      configuredOnlyChanged
    }
  }
}
