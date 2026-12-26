import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as httpClient from '../../network/http-client'
import { startBf16UsageFetch, hashBf16Config } from './service-bf16-usage-fetch'
import { withFetchingStatus } from './service-result-policy'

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
})
