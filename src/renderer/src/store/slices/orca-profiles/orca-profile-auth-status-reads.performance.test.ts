// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// PR #70882 put the Orca account pane above Stats, so opening Usage details re-read auth on every visit.
it('reuses a recent auth status read for surface mounts but not for explicit refreshes', async () => {
  vi.useFakeTimers()
  const authStatus = vi.fn().mockResolvedValue({ state: 'local', configured: true })
  vi.stubGlobal('api', { orcaProfiles: { authStatus } })
  const { fetchOrcaProfileAuthStatus } = useAppStore.getState()

  await fetchOrcaProfileAuthStatus('mount')
  await fetchOrcaProfileAuthStatus('mount')
  expect(authStatus).toHaveBeenCalledTimes(1)

  await fetchOrcaProfileAuthStatus()
  expect(authStatus).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(60_000)
  await fetchOrcaProfileAuthStatus('mount')
  expect(authStatus).toHaveBeenCalledTimes(3)
})
