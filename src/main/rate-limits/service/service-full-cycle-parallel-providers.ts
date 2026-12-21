import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
import {
  resolveXiaomiMimoCycleState,
  startXiaomiMimoUsageFetch
} from './service-xiaomi-mimo-usage-fetch'
import {
  startCopilotUsageFetch,
  type CopilotUsageFetchTask,
  type CopilotUsageHost
} from './service-copilot-usage-fetch'
import type { SettledProviderResult } from './service-sibling-provider-result'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { XiaomiMimoCycleState } from './service-xiaomi-mimo-cycle-state'
import { resolveXiaomiMimoConfigFromResolver } from './service-xiaomi-mimo-usage-fetch'
import { toErrorMessage, type DeepSeekResolvedConfig } from './service-types'

type RestorableUsageTask = { restoreIfAborted(): void }

export function restoreIfParallelUsageAborted(...tasks: RestorableUsageTask[]): void {
  for (const task of tasks) {
    task.restoreIfAborted()
  }
}

type DeepSeekUsageTask = ReturnType<typeof startDeepSeekUsageFetch>
type XiaomiMimoUsageTask = ReturnType<typeof startXiaomiMimoUsageFetch>

export type EarlyParallelUsageFetches = {
  museBeforeFetch: ProviderRateLimits | null
  museEnabled: boolean
  museProviderSignal: AbortSignal
  museCycle: AbortController
  museResultPromise: ReturnType<typeof startMuseUsageFetch>
  deepseekBeforeFetch: ProviderRateLimits | null
  deepseekProviderSignal: AbortSignal
  deepseekCycle: AbortController
  deepseekTask: DeepSeekUsageTask
  xiaomiMimoBeforeFetch: ProviderRateLimits | null
  xiaomiMimoProviderSignal: AbortSignal
  xiaomiMimoCycle: AbortController
  xiaomiMimoTask: XiaomiMimoUsageTask
  copilotTask: CopilotUsageFetchTask
  abortIfPrepareFailed: (prepared: FetchAllCyclePrepared | undefined) => Promise<void>
}

export type EarlyParallelUsageHost = {
  state: Pick<RateLimitState, 'muse' | 'deepseek' | 'xiaomiMimo'>
  isProviderUsageEnabled(provider: 'muse' | 'deepseek' | 'xiaomi-mimo'): boolean
  providerUsageAbortSignal(provider: 'muse' | 'deepseek' | 'xiaomi-mimo'): AbortSignal
  providerUsageGate: Pick<ProviderUsageGate, 'hasDisabledMuseOverride'>
  withFetchingStatus(
    previous: ProviderRateLimits | null,
    provider: 'muse' | 'deepseek' | 'xiaomi-mimo'
  ): ProviderRateLimits
  updateState(state: RateLimitState): void
  resolveDeepSeekConfig(): Promise<DeepSeekResolvedConfig>
  deepseekFetchGeneration: number
  lastDeepSeekConfigHash: string
  xiaomiMimoCycle: XiaomiMimoCycleState
  copilotUsageHost(): CopilotUsageHost
}

export function startEarlyParallelUsageFetches(
  host: EarlyParallelUsageHost,
  signal: AbortSignal,
  options?: { force?: boolean }
): EarlyParallelUsageFetches {
  const museBeforeFetch = host.state.muse
  const museEnabled = host.isProviderUsageEnabled('muse')
  const museProviderSignal = host.providerUsageAbortSignal('muse')
  const museCycle = new AbortController()
  const museResultPromise = startMuseUsageFetch({
    signal: AbortSignal.any([signal, museProviderSignal, museCycle.signal]),
    enabled: museEnabled,
    previous: museBeforeFetch,
    hasDisabledMuseOverride: host.providerUsageGate.hasDisabledMuseOverride(),
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'muse'),
    onBeforeFetch: (muse) => host.updateState({ ...host.state, muse } as RateLimitState)
  })
  const deepseekBeforeFetch = host.state.deepseek
  const deepseekProviderSignal = host.providerUsageAbortSignal('deepseek')
  const deepseekCycle = new AbortController()
  const deepseekTask = startDeepSeekUsageFetch({
    signal: AbortSignal.any([signal, deepseekProviderSignal, deepseekCycle.signal]),
    enabled: host.isProviderUsageEnabled('deepseek'),
    rateLimitedUntilMs: !options?.force ? deepseekBeforeFetch?.usageMetadata?.retryAtMs : undefined,
    previous: deepseekBeforeFetch,
    resolveConfig: () => host.resolveDeepSeekConfig(),
    getGeneration: () => host.deepseekFetchGeneration,
    getLastConfigHash: () => host.lastDeepSeekConfigHash,
    onConfigChanged: (nextHash) => {
      host.lastDeepSeekConfigHash = nextHash
      host.deepseekFetchGeneration += 1
    },
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'deepseek'),
    onBeforeFetch: (deepseek) => host.updateState({ ...host.state, deepseek } as RateLimitState),
    getCurrent: () => host.state.deepseek
  })
  const xiaomiMimoBeforeFetch = host.state.xiaomiMimo
  const xiaomiMimoProviderSignal = host.providerUsageAbortSignal('xiaomi-mimo')
  const xiaomiMimoCycle = new AbortController()
  const xiaomiMimoTask = startXiaomiMimoUsageFetch({
    signal: AbortSignal.any([signal, xiaomiMimoProviderSignal, xiaomiMimoCycle.signal]),
    enabled: host.isProviderUsageEnabled('xiaomi-mimo'),
    rateLimitedUntilMs: !options?.force
      ? xiaomiMimoBeforeFetch?.usageMetadata?.retryAtMs
      : undefined,
    previous: xiaomiMimoBeforeFetch,
    resolveConfig: () =>
      resolveXiaomiMimoConfigFromResolver(host.xiaomiMimoCycle.configResolver, toErrorMessage),
    getGeneration: () => host.xiaomiMimoCycle.fetchGeneration,
    getLastConfigHash: () => host.xiaomiMimoCycle.lastConfigHash,
    onConfigChanged: (nextHash) => {
      host.xiaomiMimoCycle.lastConfigHash = nextHash
      host.xiaomiMimoCycle.fetchGeneration += 1
    },
    withFetchingStatus: (prev) => host.withFetchingStatus(prev, 'xiaomi-mimo'),
    onBeforeFetch: (xiaomiMimo) =>
      host.updateState({ ...host.state, xiaomiMimo } as RateLimitState),
    getCurrent: () => host.state.xiaomiMimo
  })
  const copilotTask = startCopilotUsageFetch(host.copilotUsageHost(), signal)
  return {
    museBeforeFetch,
    museEnabled,
    museProviderSignal,
    museCycle,
    museResultPromise,
    deepseekBeforeFetch,
    deepseekProviderSignal,
    deepseekCycle,
    deepseekTask,
    xiaomiMimoBeforeFetch,
    xiaomiMimoProviderSignal,
    xiaomiMimoCycle,
    xiaomiMimoTask,
    copilotTask,
    async abortIfPrepareFailed(prepared) {
      if (prepared) {
        return
      }
      museCycle.abort()
      deepseekCycle.abort()
      xiaomiMimoCycle.abort()
      copilotTask.abort()
      await Promise.all([
        museResultPromise,
        deepseekTask.promise,
        xiaomiMimoTask.promise,
        copilotTask.promise
      ])
      restoreIfParallelUsageAborted(deepseekTask, xiaomiMimoTask)
    }
  }
}

export type LateParallelUsageHost = EarlyParallelUsageHost & {
  state: RateLimitState
  isProviderUsageEnabled(provider: 'muse' | 'deepseek' | 'xiaomi-mimo' | 'grok'): boolean
  applyStalePolicy(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits
  trackActiveFailureStreak(
    provider: 'grok' | 'muse' | 'deepseek' | 'xiaomi-mimo',
    reading: ProviderRateLimits
  ): void
  resolveMistralVibeFetch(
    settled: SettledProviderResult | null,
    cycle: FetchAllCyclePrepared
  ): ProviderRateLimits | null
}

export async function publishLateParallelUsageReadings(options: {
  host: LateParallelUsageHost
  signal: AbortSignal
  prepared: FetchAllCyclePrepared
  parallel: EarlyParallelUsageFetches
  previousState: RateLimitState
}): Promise<void> {
  const { host, signal, prepared, parallel, previousState } = options
  const [grokSettled, museSettled, deepseekFetch, xiaomiMimoFetch, copilotSettled, vibe] =
    await Promise.all([
      prepared.grokResultPromise,
      parallel.museResultPromise,
      parallel.deepseekTask.promise,
      parallel.xiaomiMimoTask.promise,
      parallel.copilotTask.promise,
      prepared.mistralVibeResultPromise
    ])
  if (signal.aborted) {
    restoreIfParallelUsageAborted(parallel.deepseekTask, parallel.xiaomiMimoTask)
    return
  }
  const shouldApplyGrok = !prepared.grokDisabled && host.isProviderUsageEnabled('grok')
  const grok = settleSiblingProviderResult('grok', grokSettled)
  if (shouldApplyGrok) {
    host.trackActiveFailureStreak('grok', grok)
  }
  const applyStalePolicy = host.applyStalePolicy.bind(host)
  const muse = resolveMuseCycleState({
    museEnabledAtStart: parallel.museEnabled,
    museEnabledNow: host.isProviderUsageEnabled('muse'),
    aborted: parallel.museProviderSignal.aborted,
    settled: museSettled,
    beforeFetch: parallel.museBeforeFetch,
    current: host.state.muse,
    hasDisabledMuseOverride: host.providerUsageGate.hasDisabledMuseOverride(),
    applyStalePolicy,
    onSettled: (reading) => host.trackActiveFailureStreak('muse', reading)
  })
  const deepseek = resolveDeepSeekCycleState({
    enabledNow: host.isProviderUsageEnabled('deepseek'),
    aborted: parallel.deepseekProviderSignal.aborted,
    currentGeneration: host.deepseekFetchGeneration,
    fetchGeneration: deepseekFetch.generation,
    configChanged: deepseekFetch.configChanged,
    skipped: deepseekFetch.skipped,
    settled: deepseekFetch.settled,
    beforeFetch: parallel.deepseekBeforeFetch,
    current: host.state.deepseek,
    applyStalePolicy,
    onSettled: (reading) => host.trackActiveFailureStreak('deepseek', reading)
  })
  const xiaomiMimo = resolveXiaomiMimoCycleState({
    enabledNow: host.isProviderUsageEnabled('xiaomi-mimo'),
    aborted: parallel.xiaomiMimoProviderSignal.aborted,
    currentGeneration: host.xiaomiMimoCycle.fetchGeneration,
    fetchGeneration: xiaomiMimoFetch.generation,
    configChanged: xiaomiMimoFetch.configChanged,
    skipped: xiaomiMimoFetch.skipped,
    settled: xiaomiMimoFetch.settled,
    beforeFetch: parallel.xiaomiMimoBeforeFetch,
    current: host.state.xiaomiMimo,
    applyStalePolicy,
    onSettled: (reading) => host.trackActiveFailureStreak('xiaomi-mimo', reading)
  })
  const mistralVibe = host.resolveMistralVibeFetch(vibe, prepared)
  const copilot = parallel.copilotTask.resolve(copilotSettled)
  const nextGrok = shouldApplyGrok ? applyStalePolicy(grok, previousState.grok) : host.state.grok
  host.updateState({
    ...host.state,
    grok: nextGrok,
    muse,
    deepseek,
    xiaomiMimo,
    copilot,
    mistralVibe
  })
}
