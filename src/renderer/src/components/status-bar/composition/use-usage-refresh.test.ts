// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyKimiBalance } from '../../../../../shared/agent-usage/kimi-api'
import { useUsageRefresh } from './use-usage-refresh'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const balance = { ...emptyKimiBalance, configured: true, updatedAt: 123, preferenceRevision: 7 }

it('lets providers finish and refresh again while the same local balance request is pending', async () => {
  const local = Promise.withResolvers<typeof balance>()
  const providers = Promise.withResolvers<void>()
  let requests = 0
  vi.stubGlobal('api', {
    kimiApi: {
      refresh: async (mode: unknown) => {
        if (mode !== 'shared') {
          throw new Error('Shared refresh cannot start a dedicated query')
        }
        requests++
        return local.promise
      }
    }
  })
  const { result } = renderHook(() => useUsageRefresh(balance))
  act(() => {
    void result.current.refreshAll(() => providers.promise)
  })
  expect(result.current.isRefreshing).toBe(true)
  expect(result.current.kimiRefresh.busy).toBe(true)
  await act(async () => providers.resolve())
  expect(result.current.isRefreshing).toBe(false)
  expect(result.current.kimiRefresh.busy).toBe(true)
  const retry = Promise.withResolvers<void>()
  act(() => {
    void result.current.refreshAll(() => retry.promise)
  })
  expect(result.current.isRefreshing).toBe(true)
  expect(requests).toBe(1)
  await act(async () => local.reject(new Error('Disconnected')))
  expect(result.current.kimiRefresh).toMatchObject({ busy: false, error: 'failed' })
  expect(result.current.isRefreshing).toBe(true)
  await act(async () => retry.resolve())
  expect(result.current.isRefreshing).toBe(false)
})

it('leaves first use to a dedicated query and keeps the global refresh available', async () => {
  const { result } = renderHook(() => useUsageRefresh({ ...balance, updatedAt: null }))
  await act(async () => result.current.refreshAll(async () => {}))
  expect(result.current.kimiRefresh).toMatchObject({ busy: false, error: null })
  expect(result.current.isRefreshing).toBe(false)
})
