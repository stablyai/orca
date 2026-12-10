import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
import {
  resolveOpenRouterCycleState,
  startOpenRouterUsageFetch
} from './service-openrouter-usage-fetch'
import type {
  ActiveRateLimitProvider,
  DeepSeekResolvedConfig,
  OpenRouterResolvedConfig
} from './service-types'

export type PrepaidParallelFetchHost = {
  isProviderUsageEnabled: (provider: 'deepseek' | 'openrouter') => boolean
  providerUsageAbortSignal: (provider: 'deepseek' | 'openrouter') => AbortSignal
  getDeepSeek: () => ProviderRateLimits | null
  setDeepSeek: (reading: ProviderRateLimits | null) => void
  resolveDeepSeekConfig: () => Promise<DeepSeekResolvedConfig>
  getDeepSeekGeneration: () => number
  getLastDeepSeekConfigHash: () => string
  onDeepSeekConfigChanged: (hash: string) => void
  getOpenRouter: () => ProviderRateLimits | null
  setOpenRouter: (reading: ProviderRateLimits | null) => void
  resolveOpenRouterConfig: () => Promise<OpenRouterResolvedConfig>
  getOpenRouterGeneration: () => number
  getLastOpenRouterConfigHash: () => string
  onOpenRouterConfigChanged: (hash: string) => void
  withFetchingStatus: (
    previous: ProviderRateLimits | null,
    provider: 'deepseek' | 'openrouter'
  ) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackActiveFailureStreak: (provider: ActiveRateLimitProvider, reading: ProviderRateLimits) => void
}

export function startPrepaidParallelUsageFetches(
  host: PrepaidParallelFetchHost,
  signal: AbortSignal,
  options?: { force?: boolean }
) {
  const deepseekBeforeFetch = host.getDeepSeek()
  const deepseekProviderSignal = host.providerUsageAbortSignal('deepseek')
  const deepseekCycle = new AbortController()
  const deepseekTask = startDeepSeekUsageFetch({
    signal: AbortSignal.any([signal, deepseekProviderSignal, deepseekCycle.signal]),
    enabled: host.isProviderUsageEnabled('deepseek'),
    rateLimitedUntilMs: !options?.force ? deepseekBeforeFetch?.usageMetadata?.retryAtMs : undefined,
    previous: deepseekBeforeFetch,
    resolveConfig: () => host.resolveDeepSeekConfig(),
    getGeneration: () => host.getDeepSeekGeneration(),
    getLastConfigHash: () => host.getLastDeepSeekConfigHash(),
    onConfigChanged: (nextHash) => host.onDeepSeekConfigChanged(nextHash),
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'deepseek'),
    onBeforeFetch: (reading) => host.setDeepSeek(reading),
    getCurrent: () => host.getDeepSeek()
  })

  const openrouterBeforeFetch = host.getOpenRouter()
  const openrouterProviderSignal = host.providerUsageAbortSignal('openrouter')
  const openrouterCycle = new AbortController()
  const openrouterTask = startOpenRouterUsageFetch({
    signal: AbortSignal.any([signal, openrouterProviderSignal, openrouterCycle.signal]),
    enabled: host.isProviderUsageEnabled('openrouter'),
    rateLimitedUntilMs: !options?.force
      ? openrouterBeforeFetch?.usageMetadata?.retryAtMs
      : undefined,
    previous: openrouterBeforeFetch,
    resolveConfig: () => host.resolveOpenRouterConfig(),
    getGeneration: () => host.getOpenRouterGeneration(),
    getLastConfigHash: () => host.getLastOpenRouterConfigHash(),
    onConfigChanged: (nextHash) => host.onOpenRouterConfigChanged(nextHash),
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'openrouter'),
    onBeforeFetch: (reading) => host.setOpenRouter(reading),
    getCurrent: () => host.getOpenRouter()
  })

  return {
    abort: (): void => {
      deepseekCycle.abort()
      openrouterCycle.abort()
    },
    restoreIfAborted: (): void => {
      deepseekTask.restoreIfAborted()
      openrouterTask.restoreIfAborted()
    },
    promise: Promise.all([deepseekTask.promise, openrouterTask.promise]),
    resolve: ([deepseekFetch, openrouterFetch]: [
      Awaited<typeof deepseekTask.promise>,
      Awaited<typeof openrouterTask.promise>
    ]) => ({
      deepseek: resolveDeepSeekCycleState({
        enabledNow: host.isProviderUsageEnabled('deepseek'),
        aborted: deepseekProviderSignal.aborted,
        currentGeneration: host.getDeepSeekGeneration(),
        fetchGeneration: deepseekFetch.generation,
        configChanged: deepseekFetch.configChanged,
        skipped: deepseekFetch.skipped,
        settled: deepseekFetch.settled,
        beforeFetch: deepseekBeforeFetch,
        current: host.getDeepSeek(),
        applyStalePolicy: (fresh, prev) => host.applyStalePolicy(fresh, prev),
        onSettled: (reading) => host.trackActiveFailureStreak('deepseek', reading)
      }),
      openrouter: resolveOpenRouterCycleState({
        enabledNow: host.isProviderUsageEnabled('openrouter'),
        aborted: openrouterProviderSignal.aborted,
        currentGeneration: host.getOpenRouterGeneration(),
        fetchGeneration: openrouterFetch.generation,
        configChanged: openrouterFetch.configChanged,
        skipped: openrouterFetch.skipped,
        settled: openrouterFetch.settled,
        beforeFetch: openrouterBeforeFetch,
        current: host.getOpenRouter(),
        applyStalePolicy: (fresh, prev) => host.applyStalePolicy(fresh, prev),
        onSettled: (reading) => host.trackActiveFailureStreak('openrouter', reading)
      })
    })
  }
}
