import { afterEach, expect, it, vi } from 'vitest'
import type { WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import { useAppStore } from '../index'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState({ startupSessionHydrated: false, wslMovedProjects: [] })
})

it('lets startup go on when an earlier read had failed and its own works', async () => {
  const listWslMoved = vi.fn(async () => [])
  for (let failure = 0; failure < 3; failure++) {
    listWslMoved.mockRejectedValueOnce(new Error('unreadable'))
  }
  const removeEventListener = vi.fn()
  vi.stubGlobal('window', {
    api: { repos: { listWslMoved } },
    addEventListener: () => {},
    removeEventListener
  })
  vi.spyOn(console, 'warn').mockReturnValue()
  vi.useFakeTimers()
  const { fetchWslMovedProjects } = useAppStore.getState()
  const earlier = fetchWslMovedProjects()
  await vi.advanceTimersByTimeAsync(2_000)
  await earlier

  let done = false
  void fetchWslMovedProjects({ beforeSessionRead: true }).then(() => (done = true))
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().startupSessionHydrated).toBe(false)
  expect(done).toBe(true)
  expect(removeEventListener).toHaveBeenCalledOnce()
})

it('keeps the newer list startup read while a retry waited for hydration', async () => {
  const moved: WslMovedProject = {
    kind: 'repo',
    id: 'repo-1',
    displayName: 'repo',
    path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
    distro: 'Ubuntu'
  }
  const listWslMoved = vi.fn(async (): Promise<WslMovedProject[]> => [])
  for (let failure = 0; failure < 3; failure++) {
    listWslMoved.mockRejectedValueOnce(new Error('unreadable'))
  }
  let retry = (): void => {}
  vi.stubGlobal('window', {
    api: { repos: { listWslMoved }, session: { get: async () => ({}) } },
    addEventListener: (_event: string, listener: () => void) => (retry = listener),
    removeEventListener: () => {}
  })
  vi.spyOn(console, 'warn').mockReturnValue()
  vi.useFakeTimers()
  const { fetchWslMovedProjects } = useAppStore.getState()
  const failed = fetchWslMovedProjects({ beforeSessionRead: true })
  await vi.advanceTimersByTimeAsync(2_000)
  await failed
  retry()
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(0)
  expect(listWslMoved).toHaveBeenCalledTimes(4)

  listWslMoved.mockResolvedValue([moved])
  await fetchWslMovedProjects({ beforeSessionRead: true })
  useAppStore.setState({ startupSessionHydrated: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().wslMovedProjects).toEqual([moved])
})
