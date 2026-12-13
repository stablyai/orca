import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS } from '../providers/antigravity/antigravity-usage-command'
import { antigravityUsageSignInHold } from '../providers/antigravity/antigravity-usage-credential-gate'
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
  private museUsageEnabledResolver: MuseUsageEnabledResolver | null = null
  private providerUsagePolicyResolver: ProviderUsagePolicyResolver | null = null
  private codexPollingController = new AbortController()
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
    const policy = this.getPolicy(provider, hasPairedViewer)
    return policy !== 'disabled' && policy !== 'polling-paused'
  }

  isActiveForPolling(provider: ActiveRateLimitProvider, hasPairedViewer: boolean): boolean {
    const policy = this.getPolicy(provider, hasPairedViewer)
    if (policy === 'disabled' || policy === 'polling-paused') {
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
  isMissingCredentialSkip(provider: 'opencode-go' | 'zcode', hasPairedViewer: boolean): boolean {
    return (
      this.configuredOnlySkipped.has(provider) &&
      this.getPolicy(provider, hasPairedViewer) === 'configured-only'
    )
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

  codexPollingSignal(): AbortSignal {
    return this.codexPollingController.signal
  }

  private pausePolling(provider: GatedUsageProvider, current: ProviderRateLimits | null): void {
    const settled = this.takeSuspendedReading(provider)
    if (provider === 'codex') {
      this.codexPollingController.abort()
      this.codexPollingController = new AbortController()
    }
    if (provider === 'antigravity') {
      const isSignInHold = (reading: ProviderRateLimits | null): reading is ProviderRateLimits =>
        reading?.usageMetadata?.retryAtMs === ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS
      const hold = isSignInHold(current) ? current : settled
      if (isSignInHold(hold)) {
        this.suspendReading(
          provider,
          antigravityUsageSignInHold(ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS, hold.updatedAt)
        )
      }
    }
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
      deepseek: this.signal('deepseek')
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
      if (policy === 'disabled' || policy === 'polling-paused') {
        if (previousPolicy !== policy) {
          if (policy === 'polling-paused') {
            this.pausePolling(provider, state[slot])
          } else {
            this.suspendReading(provider, state[slot])
          }
          this.abort(provider)
          onDisabled(provider)
          if (state[slot] !== disabledSnapshot) {
            nextState[slot] = disabledSnapshot
            stateChanged = true
          }
        }
        continue
      }
      if (previousPolicy === 'polling-paused') {
        markReEnabled(provider)
      } else if (provider === 'antigravity' && previousPolicy === 'disabled') {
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
