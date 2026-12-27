import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import * as httpClient from '../../network/http-client'
import { ProviderUsageGate } from './provider-usage-gate'
import { startBf16UsageFetch, hashBf16Config } from './service-bf16-usage-fetch'
import { withFetchingStatus } from './service-result-policy'
import { Bf16Usage } from './sibling-providers/bf16-usage'
import type { InternalRateLimitState } from './service-types'

function makeBalanceReading(total: number, provenance: string): ProviderRateLimits {
  return {
    provider: 'bf16',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: {
      available: true,
      entries: [{ currencyCode: 'USD', total, granted: 0, toppedUp: total, reserved: 0 }]
    },
    updatedAt: 1_000,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web', credentialSource: 'api-key', authProvenance: provenance }
  }
}

describe('startBf16UsageFetch', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not restore a prior credential balance when aborted after an external key change', async () => {
    let releaseFetch!: () => void
    const fetchStarted = new Promise<void>((resolve) => {
      vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
        fetch: vi.fn(
          () =>
            new Promise<Response>((_res, rej) => {
              resolve()
              releaseFetch = () => rej(new DOMException('aborted', 'AbortError'))
            })
        ),
        proxySession: () => null
      })
    })

    const priorReading = makeBalanceReading(42, 'saved:key-a')
    let current: ProviderRateLimits | null = priorReading
    let generation = 1
    let lastConfigHash = hashBf16Config({
      config: { apiKey: 'bf16-key-a', source: 'saved' },
      error: null
    })

    const controller = new AbortController()
    const task = startBf16UsageFetch({
      signal: controller.signal,
      enabled: true,
      previous: priorReading,
      resolveConfig: async () => ({
        config: { apiKey: 'bf16-key-b', source: 'saved' },
        error: null
      }),
      getGeneration: () => generation,
      getLastConfigHash: () => lastConfigHash,
      onConfigChanged: (nextHash) => {
        lastConfigHash = nextHash
        generation += 1
      },
      withFetchingStatus: (prev) => withFetchingStatus(prev, 'bf16'),
      onBeforeFetch: (next) => {
        current = next
      },
      getCurrent: () => current
    })

    await fetchStarted
    expect(generation).toBe(2)
    expect(current).toMatchObject({ provider: 'bf16', status: 'fetching' })

    controller.abort()
    releaseFetch()
    await task.promise
    task.restoreIfAborted()

    expect(current).toBeNull()
  })

  it.each(['standalone', 'full'])(
    'clears the pending same-key save when a %s refresh is cancelled',
    async (cycle) => {
      const controller = new AbortController()
      vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(
            Response.json({ object: 'account', balance: { available_usd: 42 } })
          )
          .mockImplementationOnce(async () => {
            controller.abort()
            throw new DOMException('aborted', 'AbortError')
          }),
        proxySession: () => null
      })

      const gate = new ProviderUsageGate()
      let state: InternalRateLimitState = { ...createEmptyRateLimitState(), bf16: null }
      const bf16Usage = new Bf16Usage({
        applyStalePolicy: (fresh) => fresh,
        currentState: () => state,
        isProviderUsageEnabled: (provider) => gate.isEnabled(provider),
        providerUsageAbortSignal: (provider) => gate.signal(provider),
        providerUsageGate: gate,
        trackActiveFailureStreak: () => {},
        updateState: (next) => {
          state = next
        },
        withFetchingStatus: (prev, provider) => withFetchingStatus(prev, provider)
      })
      bf16Usage.configResolver = async () => ({ apiKey: 'bf16-key-a', source: 'saved' })

      await bf16Usage.runCycle(controller.signal)
      expect(state.bf16?.status).toBe('ok')
      bf16Usage.invalidateCredentialState()
      expect(state.bf16?.status).toBe('fetching')

      if (cycle === 'standalone') {
        await bf16Usage.runCycle(controller.signal, { force: true })
      } else {
        const task = bf16Usage.startFullCycle(controller.signal)
        await task.promise
        task.restoreIfAborted()
      }

      expect(controller.signal.aborted).toBe(true)
      expect(state.bf16).toBeNull()
    }
  )
})
