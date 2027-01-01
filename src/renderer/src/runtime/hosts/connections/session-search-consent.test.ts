// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useSessionSearchPermits } from './session-search-consent'

vi.mock('@/store/index', async () => {
  const { createChunkedStore } = await import('@/store/create-chunked-store')
  return { useAppStore: createChunkedStore()(() => ({ runtimeEnvironments: [] })) }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('renews a search permit when WSL becomes ready without a runtime status change', async () => {
  const hosts = ['runtime:wsl'] as const
  const status = {
    runtimeId: 'runtime',
    rendererGraphEpoch: 0,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  const statuses = new Map([['wsl', { status, checkedAt: 1 }]])
  useAppStore.setState({ runtimeStatusByEnvironmentId: statuses })
  const renewed = Promise.withResolvers<{ enabled: boolean }>()
  const searchStatus = vi.fn(() => renewed.promise).mockResolvedValueOnce({ enabled: true })
  vi.stubGlobal('api', { aiVault: { searchStatus } })
  const { result, unmount } = renderHook(() => useSessionSearchPermits(hosts, statuses))
  await act(async () => {})
  expect(result.current.has(hosts[0])).toBe(true)
  const first = result.current.get(hosts[0])
  const ready = () =>
    useAppStore.setState({
      wslHostStatuses: {
        wsl: { environmentId: 'wsl', distro: 'Ubuntu', state: 'ready', detail: null }
      }
    })
  act(ready)
  expect(result.current.has(hosts[0])).toBe(false)
  await act(async () => renewed.resolve({ enabled: true }))
  expect(result.current.has(hosts[0])).toBe(true)
  expect(result.current.get(hosts[0])).not.toBe(first)
  unmount()
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['wsl', { status, checkedAt: 2, hostContactEpoch: 1 }]])
  })
  expect(searchStatus).toHaveBeenCalledTimes(2)
})
