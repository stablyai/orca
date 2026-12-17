// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { KimiBalance } from '../../../../../shared/agent-usage/kimi-api'
import { useKimiBalance } from './use-kimi-balance'

const unavailable: KimiBalance = {
  configured: false,
  automatic: false,
  hidden: false,
  preferenceRevision: 1,
  pendingAutomatic: false,
  entry: null,
  updatedAt: null,
  retryAt: null,
  error: 'storage'
}
const paused: KimiBalance = {
  ...unavailable,
  preferenceRevision: 2,
  configured: true,
  automatic: true,
  error: null
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('recovers a paused account after a vault outage without querying its balance', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const automatic = { ...paused, preferenceRevision: 0, pendingAutomatic: null }
  let balance: KimiBalance = automatic
  const outstanding = Promise.withResolvers<KimiBalance>()
  const changes = new EventTarget()
  vi.stubGlobal('api', {
    kimiApi: {
      read: async () => balance,
      onChange(listener: () => void) {
        changes.addEventListener('change', listener)
        return () => changes.removeEventListener('change', listener)
      },
      refresh: async () => {
        if (balance !== automatic) {
          throw new Error('Pending preference must keep balance queries paused')
        }
        balance = unavailable
        changes.dispatchEvent(new Event('change'))
        return outstanding.promise
      }
    }
  })
  const { result } = renderHook(() => useKimiBalance(true))
  await act(async () => {})
  expect(result.current).toEqual(unavailable)

  await act(async () => {
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    balance = paused
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(result.current).toEqual(paused)
  await act(async () => outstanding.reject(new Error('Late automatic refresh failure')))
  expect(result.current).toEqual(paused)
})

it('uses notifications only for the published snapshot while a hidden tab waits for recovery', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const changes = new EventTarget()
  let available = false
  vi.stubGlobal('api', {
    kimiApi: {
      read: async (mode?: 'snapshot') => (mode === 'snapshot' || !available ? unavailable : paused),
      onChange(listener: () => void) {
        changes.addEventListener('change', listener)
        return () => changes.removeEventListener('change', listener)
      },
      refresh: async () => paused
    }
  })
  const { result } = renderHook(() => useKimiBalance(true))
  await act(async () => {})
  available = true
  await act(async () => {
    changes.dispatchEvent(new Event('change'))
  })
  expect(result.current).toEqual(unavailable)
  await act(async () => {
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(result.current).toEqual(paused)
})

it.each(['mount', 'snapshot', 'automatic'])(
  'recovers from a rejected %s IPC by reading the current preference before polling',
  async (source) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const changes = new EventTarget()
    let disconnected = source === 'mount'
    let balance: KimiBalance =
      source === 'automatic' ? { ...paused, pendingAutomatic: null } : paused
    vi.stubGlobal('api', {
      kimiApi: {
        read: async () => {
          if (disconnected) {
            throw new Error('Offline')
          }
          return balance
        },
        onChange(listener: () => void) {
          changes.addEventListener('change', listener)
          return () => changes.removeEventListener('change', listener)
        },
        refresh: async () => {
          disconnected = true
          throw new Error('Offline')
        }
      }
    })
    const { result } = renderHook(() => useKimiBalance(true))
    expect(result.current).toBeUndefined()
    await act(async () => {})
    if (source === 'snapshot') {
      expect(result.current).toEqual(paused)
      disconnected = true
      await act(async () => {
        changes.dispatchEvent(new Event('change'))
      })
    }
    expect(result.current).toBeNull()
    await act(async () => {
      visibility.mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      disconnected = false
      balance = { ...paused, preferenceRevision: 3 }
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(result.current).toEqual(balance)
  }
)
