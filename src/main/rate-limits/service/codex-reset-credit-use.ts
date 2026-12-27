import {
  normalizeCodexAccountSelectionTarget,
  type NormalizedCodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type {
  CodexRateLimitResetOutcome,
  CodexRateLimitResetResult,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../../shared/errors/error-message'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { withUsageReadingAccount } from '../providers/usage-reading-account'
import type { ActiveReadings } from './active-readings'
import {
  codexUsageProvenance,
  missingWslCodexHomeReading,
  type CodexUsageAccount
} from './codex-usage-account'
import type { FailureBackoff } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import { applyStalePolicy } from './service-result-policy'
import type { SharedFetchQueue } from './shared-fetch-queue'
import { isSameUsageTarget } from './usage-reading-source'

const CODEX_RESET_REFRESH_RETRIES = 3
const CODEX_RESET_REFRESH_DELAY_MS = 250

function waitForCodexResetRefresh(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, CODEX_RESET_REFRESH_DELAY_MS))
}

function codexResetUsageVisible(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): boolean {
  if (fresh.status !== 'ok') {
    return false
  }
  if (!previous) {
    return (fresh.session?.usedPercent ?? 0) <= 0 && (fresh.weekly?.usedPercent ?? 0) <= 0
  }
  const sessionImproved =
    fresh.session !== null &&
    (previous.session === null || fresh.session.usedPercent < previous.session.usedPercent)
  const weeklyImproved =
    fresh.weekly !== null &&
    (previous.weekly === null || fresh.weekly.usedPercent < previous.weekly.usedPercent)
  return sessionImproved || weeklyImproved
}

/** Spends a Codex reset credit, then reads the account until the reset shows. */
export class CodexResetCreditUse {
  constructor(
    private readonly deps: {
      readings: ActiveReadings
      backoff: FailureBackoff
      codex: CodexUsageAccount
      cycles: FetchCycles
      queue: SharedFetchQueue
      getState: () => Promise<RateLimitState>
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  async consume(options: {
    idempotencyKey: string
    creditId?: string
    target: RateLimitRuntimeTarget
    codexHomePath: string | null
  }): Promise<CodexRateLimitResetResult> {
    const { getState, queue } = this.deps
    const codexTarget = normalizeCodexAccountSelectionTarget(options.target)
    const codexHomePath = options.codexHomePath
    const codexGeneration = this.deps.codex.generation
    const scopedStateBeforeReset = await getState()
    const missingWslCodexHome = codexHomePath ? null : missingWslCodexHomeReading(codexTarget)
    if (missingWslCodexHome) {
      if (isSameUsageTarget(this.deps.codex.target, codexTarget)) {
        await queue.fetchCodex({ force: true })
      }
      throw new Error(missingWslCodexHome.error ?? 'Codex home unavailable')
    }
    try {
      const { consumeCodexRateLimitResetCredit } = await import('../providers/codex/codex-fetcher')
      const outcome = await consumeCodexRateLimitResetCredit({
        codexHomePath,
        idempotencyKey: options.idempotencyKey,
        creditId: options.creditId,
        networkProxySettings: this.deps.networkProxySettings()
      })
      const state = await this.readAfterReset(
        codexTarget,
        codexHomePath,
        scopedStateBeforeReset,
        outcome,
        codexGeneration
      )
      return { outcome, state }
    } catch (error) {
      if (isSameUsageTarget(this.deps.codex.target, codexTarget)) {
        await queue.fetchCodex({ force: true })
      }
      throw error
    }
  }

  private async readAfterReset(
    target: NormalizedCodexAccountSelectionTarget,
    codexHomePath: string | null,
    stateBeforeReset: RateLimitState,
    outcome: CodexRateLimitResetOutcome,
    codexGeneration: number
  ): Promise<RateLimitState> {
    const { cycles, backoff, readings } = this.deps
    const redeemedAt = Date.now()
    const source = this.deps.codex.readingSource
    let fresh: ProviderRateLimits = stateBeforeReset.codex ?? {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'fetching'
    }
    for (
      let attempt = 0;
      attempt <= (outcome === 'reset' ? CODEX_RESET_REFRESH_RETRIES : 0);
      attempt += 1
    ) {
      if (attempt > 0) {
        await waitForCodexResetRefresh()
      }
      const controller = cycles.begin()
      try {
        const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
        fresh = await fetchCodexRateLimits({
          codexHomePath,
          networkProxySettings: this.deps.networkProxySettings(),
          signal: controller.signal
        })
      } catch (error) {
        fresh = {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: Date.now(),
          error: errorMessage(error),
          status: 'error'
        }
      } finally {
        cycles.finish(controller)
      }
      if (outcome !== 'reset' || codexResetUsageVisible(fresh, stateBeforeReset.codex)) {
        break
      }
    }

    const currentCodexHome = await this.deps.codex.resolveHome(target)
    // Skips carry no provenance; never publish them as System Default usage.
    const stillActive =
      codexGeneration === this.deps.codex.generation &&
      !currentCodexHome.skip &&
      isSameUsageTarget(this.deps.codex.target, target) &&
      codexUsageProvenance(target, currentCodexHome.homePath) ===
        codexUsageProvenance(target, codexHomePath)
    // Still the redeemed home, so its account (if it is that account's own home) took this reading.
    const attributed = stillActive
      ? withUsageReadingAccount(fresh, currentCodexHome.readingAccount)
      : fresh
    const scopedCodex = applyStalePolicy(attributed, stateBeforeReset.codex)
    if (stillActive) {
      if (outcome === 'reset' && source && source === this.deps.codex.readingSource) {
        this.deps.codex.readingSource = { ...source, redeemedAt }
      }
      // Redemption is newer than prior reads; invalidate their generations before publishing.
      this.deps.codex.generation += 1
      backoff.track('codex', fresh)
      readings.set('codex', applyStalePolicy(attributed, readings.current.codex))
    }

    // Return the redeemed target even if global selection changed mid-request.
    return { ...stateBeforeReset, codex: scopedCodex, codexTarget: target }
  }
}
