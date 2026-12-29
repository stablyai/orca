import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import {
  allowsClaudePtyFallback,
  allowsClaudeUsagePanelSupplement,
  type ClaudeUsageAccount
} from './claude-usage-account'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import type { ExternalUsageService } from './external-usage-service'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { shouldSkipAutomatedFetch, type FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import { withFetchingStatus } from './service-result-policy'
import { isSameUsageTarget } from './usage-reading-source'

/** One read of the selected Claude account alone. */
export class ClaudeUsageCycle {
  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      credentialWatcher: CredentialChangeWatcher
      externalUsage?: ExternalUsageService
      claude: ClaudeUsageAccount
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  async run(
    signal: AbortSignal,
    options?: { force?: boolean; explicit?: boolean; allowDisabled?: boolean; requestedAt?: number }
  ): Promise<void> {
    const { gate, readings, credentialWatcher, backoff } = this.deps
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !gate.isEnabled('claude')) {
      readings.set('claude', providerDisabledUsageSnapshot('claude'))
      return
    }
    // Why: automated checks must honor the endpoint's Retry-After even when live display is available.
    if (!options?.force && shouldSkipAutomatedFetch('claude', readings.current.claude)) {
      return
    }
    const claudeProviderSignal = gate.signal('claude')
    const claudeSignal = allowDisabled
      ? AbortSignal.any([signal, this.deps.claude.signal])
      : AbortSignal.any([signal, this.deps.claude.signal, claudeProviderSignal])
    const oauthEnabled = this.deps.claude.isOAuthEnabled()
    const claudeTarget = this.deps.claude.target
    const claudeGeneration = this.deps.claude.generation
    const isAborted = () =>
      signal.aborted ||
      (!allowDisabled && (claudeProviderSignal.aborted || !gate.isEnabled('claude')))
    const claudeAuthPreparation = await this.deps.claude.authResolver?.(claudeTarget)
    if (isAborted() || claudeGeneration !== this.deps.claude.generation) {
      return
    }
    this.deps.claude.rememberLogin(claudeAuthPreparation, claudeGeneration, claudeTarget)
    const selectedAccountId = claudeAuthPreparation?.readingAccount?.accountId ?? null
    const source = this.deps.externalUsage?.resolveFor('claude', selectedAccountId)
    if (this.deps.externalUsage && source?.mode === 'external') {
      const next = await this.deps.externalUsage.readClaude(source.external, {
        authPreparation: claudeAuthPreparation,
        target: claudeTarget,
        liveUsage: () => this.deps.claude.liveUsage,
        signal: claudeSignal,
        force: options?.force
      })
      // Why claudeSignal: saving sources aborts reads without a new generation; keep the shown reading.
      if (
        !isAborted() &&
        !claudeSignal.aborted &&
        claudeGeneration === this.deps.claude.generation
      ) {
        this.deps.claude.recordCheck(next)
        readings.set('claude', next)
      }
      return
    }
    // After the snapshot: statusLine posts are dropped until one names the selected account.
    if (!oauthEnabled || !this.deps.claude.isOAuthEnabled()) {
      readings.set('claude', this.deps.claude.usageWithoutOAuth())
      return
    }
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const previousState = readings.current
    const startClaude = withFetchingStatus(previousState.claude, 'claude')
    if (previousState.claude?.status !== 'fetching' && startClaude !== previousState.claude) {
      readings.update({ ...previousState, claude: startClaude })
    }
    const watchDir = this.deps.claude.watchedConfigDir(claudeAuthPreparation)
    await credentialWatcher.watchHost('claude', claudeTarget.runtime, watchDir, claudeSignal)
    if (isAborted()) {
      return
    }
    const explicit = options?.explicit === true
    const fresh = await import('../providers/claude/claude-active-usage-fetch')
      .then(({ fetchActiveClaudeRateLimits }) =>
        claudeSignal.aborted
          ? providerDisabledUsageSnapshot('claude')
          : fetchActiveClaudeRateLimits({
              authPreparation: claudeAuthPreparation,
              allowPtyFallback: allowsClaudePtyFallback(claudeAuthPreparation),
              allowUsagePanelSupplement: allowsClaudeUsagePanelSupplement(),
              networkProxySettings: this.deps.networkProxySettings(),
              explicit,
              requestedAt: options?.requestedAt,
              ...this.deps.claude.bindOutcome(explicit, claudeTarget, claudeGeneration),
              signal: claudeSignal
            })
      )
      .catch((err): ProviderRateLimits => ({
        provider: 'claude',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : 'Unknown error',
        status: 'error'
      }))
    if (isAborted()) {
      return
    }
    const latestClaudeAuthPreparation = await this.deps.claude.authResolver?.(claudeTarget)
    if (isAborted()) {
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    const shouldApplyClaude =
      claudeGeneration === this.deps.claude.generation &&
      claudeProvenance === latestClaudeProvenance &&
      isSameUsageTarget(claudeTarget, this.deps.claude.target)
    if (shouldApplyClaude) {
      const nextClaude = this.deps.claude.resolveFetched(fresh, previousState.claude)
      const identical = isIdenticalClaudeObservation(readings.current.claude, nextClaude)
      backoff.trackWatched('claude', fresh)
      if (!identical) {
        this.deps.claude.rememberReadingSource(
          claudeTarget,
          claudeAuthPreparation?.configDir,
          claudeProvenance
        )
        readings.set('claude', nextClaude)
      }
    }
  }
}
