// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useKimiRefresh } from './use-kimi-refresh'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shares one in-flight refresh and replaces failures with the outcome of each retry', async () => {
  const request = Promise.withResolvers<void>()
  vi.stubGlobal('api', {
    kimiApi: {
      refresh: async (_manual: boolean, revision: number) => {
        if (revision === 1) {
          await request.promise
        }
        return revision === 2
          ? { refreshSkipped: 'stale', preferenceRevision: 3, updatedAt: null }
          : { entry: { total: 42.5 } }
      }
    }
  })
  const { result, rerender } = renderHook((revision) => useKimiRefresh(revision), {
    initialProps: 1
  })
  act(() => {
    void result.current.refresh()
  })
  await act(async () => result.current.refresh())
  expect(result.current).toMatchObject({ busy: true, error: null })
  await act(async () => request.reject(new Error('Disconnected')))
  expect(result.current).toMatchObject({ busy: false, error: 'failed' })
  rerender(2)
  await act(async () => result.current.refresh())
  rerender(3)
  expect(result.current).toMatchObject({ busy: false, error: 'stale' })
  await act(async () => result.current.refresh())
  expect(result.current).toMatchObject({ busy: false, error: null })
})

it('discards a local failure when a newer balance arrives from another window', async () => {
  vi.stubGlobal('api', {
    kimiApi: {
      refresh: async () => {
        throw new Error('Disconnected')
      }
    }
  })
  const { result, rerender } = renderHook<
    ReturnType<typeof useKimiRefresh>,
    { revision: number; time: number | null }
  >(({ revision, time }) => useKimiRefresh(revision, time), {
    initialProps: { revision: 1, time: null }
  })
  await act(async () => result.current.refresh())
  expect(result.current.error).toBe('failed')
  rerender({ revision: 1, time: 100 })
  expect(result.current.error).toBeNull()
  rerender({ revision: 2, time: null })
  expect(result.current.error).toBeNull()
})

it('retires a skipped refresh notice after a newer balance arrives', async () => {
  vi.stubGlobal('api', {
    kimiApi: {
      refresh: async () => ({
        refreshSkipped: 'stale',
        preferenceRevision: 2,
        updatedAt: 10
      })
    }
  })
  const { result, rerender } = renderHook(({ revision, time }) => useKimiRefresh(revision, time), {
    initialProps: { revision: 1, time: 10 }
  })
  await act(async () => result.current.refresh())
  expect(result.current.error).toBe('stale')
  rerender({ revision: 2, time: 10 })
  expect(result.current.error).toBe('stale')
  rerender({ revision: 2, time: 20 })
  expect(result.current.error).toBeNull()
})
