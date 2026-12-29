import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../index'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
