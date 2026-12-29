import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import {
  codexUsageProvenance,
  keepStoppedCodexReading,
  missingWslCodexHomeReading,
  type CodexUsageAccount
} from './codex-usage-account'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import type { ExternalUsageReadOutcome, ExternalUsageService } from './external-usage-service'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy, withFetchingStatus } from './service-result-policy'

/** One read of the selected Codex account alone. */
export class CodexUsageCycle {
  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      credentialWatcher: CredentialChangeWatcher
      externalUsage?: ExternalUsageService
      codex: CodexUsageAccount
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  async run(
    signal: AbortSignal,
    options?: { allowDisabled?: boolean; force?: boolean }
  ): Promise<void> {
    const { gate, readings, backoff, credentialWatcher } = this.deps
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !gate.isEnabled('codex')) {
      readings.set('codex', providerDisabledUsageSnapshot('codex'))
      return
    }
    const codexProviderSignal = gate.signal('codex')
    const codexSignal = allowDisabled ? signal : AbortSignal.any([signal, codexProviderSignal])
    const codexTarget = this.deps.codex.target
    const codexGeneration = this.deps.codex.generation
    const codexHome = await this.deps.codex.resolveHome(codexTarget)
    // Why: return before the "fetching" mark — a skipped cycle never settles it (#STA-4422).
    if (codexHome.skip) {
      if (codexGeneration !== this.deps.codex.generation) {
        return
      }
      keepStoppedCodexReading(readings, codexHome.stoppedReason)
      if (readings.current.codex?.status === 'fetching') {
        readings.set('codex', null)
      } else if (readings.current.codex?.status === 'error') {
        backoff.track('codex', readings.current.codex)
      }
      return
    }
    if (!allowDisabled && (codexProviderSignal.aborted || !gate.isEnabled('codex'))) {
      return
    }
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexUsageProvenance(codexTarget, codexHomePath)
    const previousState = readings.current

    readings.update({
      ...previousState,
      codex: withFetchingStatus(previousState.codex, 'codex')
    })

    await credentialWatcher.watchHost('codex', codexTarget.runtime, codexHomePath, codexSignal)
    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !gate.isEnabled('codex')))
    ) {
      return
    }
    const missingWslCodexHome = codexHomePath ? null : missingWslCodexHomeReading(codexTarget)
    const externalOutcome = await this.readExternal(
      codexTarget,
      codexHome.readingAccount,
      codexProvenance,
      codexSignal,
      options?.force === true
    )
    const fresh = externalOutcome.handled
      ? externalOutcome.reading
      : await (
          missingWslCodexHome
            ? Promise.resolve(missingWslCodexHome)
            : import('../providers/codex/codex-fetcher').then(({ fetchCodexRateLimits }) =>
                codexSignal.aborted
                  ? providerDisabledUsageSnapshot('codex')
                  : fetchCodexRateLimits({
                      codexHomePath,
                      readingAccount: codexHome.readingAccount,
                      networkProxySettings: this.deps.networkProxySettings(),
                      signal: codexSignal
                    })
              )
        ).catch((err): ProviderRateLimits => ({
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: Date.now(),
          error: err instanceof Error ? err.message : 'Unknown error',
          status: 'error'
        }))

    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !gate.isEnabled('codex')))
    ) {
      return
    }

    const latestCodexHome = await this.deps.codex.resolveHome(codexTarget)
    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !gate.isEnabled('codex')))
    ) {
      return
    }
    if (latestCodexHome.skip && codexGeneration === this.deps.codex.generation) {
      readings.set('codex', previousState.codex?.status === 'fetching' ? null : previousState.codex)
      return
    }
    const shouldApplyCodex =
      !latestCodexHome.skip &&
      codexGeneration === this.deps.codex.generation &&
      codexProvenance === codexUsageProvenance(codexTarget, latestCodexHome.homePath)

    if (shouldApplyCodex) {
      backoff.trackWatched('codex', fresh)
      this.deps.codex.rememberReadingSource(codexTarget, codexHomePath, codexProvenance)
    }
    readings.set(
      'codex',
      shouldApplyCodex ? applyStalePolicy(fresh, previousState.codex) : readings.current.codex
    )
  }

  private async readExternal(
    target: RateLimitRuntimeTarget,
    readingAccount: UsageReadingAccount | undefined,
    provenance: string,
    signal: AbortSignal,
    force: boolean
  ): Promise<ExternalUsageReadOutcome> {
    const external = this.deps.externalUsage
    const source = external?.resolveFor('codex', readingAccount?.accountId ?? null)
    if (!external || source?.mode !== 'external') {
      return { handled: false }
    }
    return external.readCodex(source.external, {
      target,
      readingAccount,
      provenance,
      signal,
      force
    })
  }
}
