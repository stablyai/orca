import { expect, it, vi } from 'vitest'
import { retryBrowserNetworkRouteReconnect } from './browser-network-route-reconnect-retry'

it('keeps the last failure when the recovery deadline expires during retry backoff', async () => {
  vi.useFakeTimers()
  try {
    let available = false
    const recovering = retryBrowserNetworkRouteReconnect({
      reconnect: async () => {
        if (!available) {
          throw new Error('route unavailable')
        }
        return { host: '127.0.0.1', port: 3210 }
      },
      signal: new AbortController().signal,
      deadline: Date.now() + 1,
      retryDelayMs: 100,
      recoveryKey: 'host:route'
    })
    const result = expect(recovering).rejects.toThrow('route unavailable')
    await Promise.resolve()
    available = true
    await Promise.all([vi.advanceTimersByTimeAsync(1), result])
  } finally {
    vi.useRealTimers()
  }
})
