import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
import { startCopilotUsageFetch, type CopilotUsageHost } from './service-copilot-usage-fetch'
import { startKiroUsageFetch, type KiroUsageHost } from './service-kiro-usage-fetch'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import type { DeepSeekResolvedConfig, GatedUsageProvider } from './service-types'

type ApplyStalePolicy = (
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
) => ProviderRateLimits

export type SecondaryProviderBatchHost = {
  signal: AbortSignal
  force: boolean
  isEnabled: (provider: GatedUsageProvider) => boolean
  providerSignal: (provider: GatedUsageProvider) => AbortSignal
  hasDisabledMuseOverride: () => boolean
  withFetchingStatus: (
    previous: ProviderRateLimits | null,
    provider: 'muse' | 'deepseek'
  ) => ProviderRateLimits
  getMuse: () => ProviderRateLimits | null
  setMuse: (reading: ProviderRateLimits | null) => void
  getDeepSeek: () => ProviderRateLimits | null
  setDeepSeek: (reading: ProviderRateLimits | null) => void
  resolveDeepSeekConfig: () => Promise<DeepSeekResolvedConfig>
  getDeepSeekGeneration: () => number
  getLastDeepSeekConfigHash: () => string
  onDeepSeekConfigChanged: (nextHash: string) => void
  copilotHost: CopilotUsageHost
  kiroHost: KiroUsageHost
  applyStalePolicy: ApplyStalePolicy
  trackFailureStreak: (provider: 'muse' | 'deepseek', reading: ProviderRateLimits) => void
}

export function startSecondaryUsageBatch(host: SecondaryProviderBatchHost) {
  const museBeforeFetch = host.getMuse()
  const museEnabled = host.isEnabled('muse')
  const museProviderSignal = host.providerSignal('muse')
  const museCycle = new AbortController()
  const museResultPromise = startMuseUsageFetch({
    signal: AbortSignal.any([host.signal, museProviderSignal, museCycle.signal]),
    enabled: museEnabled,
    previous: museBeforeFetch,
    hasDisabledMuseOverride: host.hasDisabledMuseOverride(),
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'muse'),
    onBeforeFetch: (muse) => host.setMuse(muse)
  })

  const deepseekBeforeFetch = host.getDeepSeek()
  const deepseekProviderSignal = host.providerSignal('deepseek')
  const deepseekCycle = new AbortController()
  const deepseekTask = startDeepSeekUsageFetch({
    signal: AbortSignal.any([host.signal, deepseekProviderSignal, deepseekCycle.signal]),
    enabled: host.isEnabled('deepseek'),
    rateLimitedUntilMs: !host.force ? deepseekBeforeFetch?.usageMetadata?.retryAtMs : undefined,
    previous: deepseekBeforeFetch,
    resolveConfig: host.resolveDeepSeekConfig,
    getGeneration: host.getDeepSeekGeneration,
    getLastConfigHash: host.getLastDeepSeekConfigHash,
    onConfigChanged: host.onDeepSeekConfigChanged,
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'deepseek'),
    onBeforeFetch: (deepseek) => host.setDeepSeek(deepseek),
    getCurrent: host.getDeepSeek
  })

  const copilotTask = startCopilotUsageFetch(host.copilotHost, host.signal)
  const kiroTask = startKiroUsageFetch(host.kiroHost, host.signal, {
    force: host.force,
    rateLimitedUntilMs: host.kiroHost.getCurrent()?.usageMetadata?.retryAtMs
  })

  const restoreIfAborted = (): void => {
    deepseekTask.restoreIfAborted()
    kiroTask.restoreIfAborted()
  }

  return {
    async abortAndSettle(): Promise<void> {
      museCycle.abort()
      deepseekCycle.abort()
      copilotTask.abort()
      kiroTask.abort()
      await Promise.all([
        museResultPromise,
        deepseekTask.promise,
        copilotTask.promise,
        kiroTask.promise
      ])
      restoreIfAborted()
    },
    restoreIfAborted,
    // Await raw results first so provider enablement/cancellation is resolved after sibling waits (e.g. Grok).
    awaitSettled() {
      return Promise.all([
        museResultPromise,
        deepseekTask.promise,
        copilotTask.promise,
        kiroTask.promise
      ])
    },
    resolve(
      settled: Awaited<
        ReturnType<
          typeof Promise.all<
            [
              typeof museResultPromise,
              typeof deepseekTask.promise,
              typeof copilotTask.promise,
              typeof kiroTask.promise
            ]
          >
        >
      >
    ): {
      muse: ProviderRateLimits | null
      deepseek: ProviderRateLimits | null
      copilot: ProviderRateLimits | null
      kiro: ProviderRateLimits | null
    } {
      const [museSettled, deepseekFetch, copilotSettled, kiroSettled] = settled
      const muse = resolveMuseCycleState({
        museEnabledAtStart: museEnabled,
        museEnabledNow: host.isEnabled('muse'),
        aborted: museProviderSignal.aborted,
        settled: museSettled,
        beforeFetch: museBeforeFetch,
        current: host.getMuse(),
        hasDisabledMuseOverride: host.hasDisabledMuseOverride(),
        applyStalePolicy: host.applyStalePolicy,
        onSettled: (reading) => host.trackFailureStreak('muse', reading)
      })
      const deepseek = resolveDeepSeekCycleState({
        enabledNow: host.isEnabled('deepseek'),
        aborted: deepseekProviderSignal.aborted,
        currentGeneration: host.getDeepSeekGeneration(),
        fetchGeneration: deepseekFetch.generation,
        configChanged: deepseekFetch.configChanged,
        skipped: deepseekFetch.skipped,
        settled: deepseekFetch.settled,
        beforeFetch: deepseekBeforeFetch,
        current: host.getDeepSeek(),
        applyStalePolicy: host.applyStalePolicy,
        onSettled: (reading) => host.trackFailureStreak('deepseek', reading)
      })
      return {
        muse,
        deepseek,
        copilot: copilotTask.resolve(copilotSettled),
        kiro: kiroTask.resolve(kiroSettled)
      }
    }
  }
}
