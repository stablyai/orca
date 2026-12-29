// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type * as LazyWithRetry from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { useManagedAuthStatus } from '@/components/orca-profiles/managed-auth-status-request'
import { registerOrcaProfileAuthIpcBridge } from '@/components/orca-profiles/orca-profile-auth-ipc-bridge'
import { useIpcEvents } from './useIpcEvents'

const bridge = vi.hoisted(() =>
  Promise.withResolvers<{ installAppLifetimeIpcEvents: () => () => void }>()
)
vi.mock('@/app-shell/startup/lazy-with-retry', async (load) => ({
  ...(await load<typeof LazyWithRetry>()),
  loadChunkWithRetry: () => bridge.promise
}))

function loadBridge(): void {
  bridge.resolve({
    installAppLifetimeIpcEvents: () => {
      const unsubs: (() => void)[] = []
      registerOrcaProfileAuthIpcBridge(unsubs)
      return () => unsubs.forEach((stop) => stop())
    }
  })
}

// #78912: the managed gate and profile hydration need one initial read even with a late IPC bridge.
it('observes sign-out before the lazy bridge loads and discards the older startup reply', async () => {
  const first = Promise.withResolvers<{ state: string }>()
  const authStatus = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ state: 'local' })
  const listeners = new Set<() => void>()
  vi.stubGlobal('api', {
    orcaProfiles: {
      authStatus,
      initialManagedDevice: true,
      list: async () => ({ profiles: [], activeProfileId: null, multiProfileUi: false }),
      onAuthStatusChanged: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    }
  })
  const view = renderHook(() => {
    useIpcEvents()
    return useManagedAuthStatus()
  })
  onTestFinished(() => {
    view.unmount()
    vi.unstubAllGlobals()
  })
  const hydration = useAppStore.getState().fetchOrcaProfiles()
  await act(async () => {})
  expect(authStatus).toHaveBeenCalledTimes(1)
  await act(async () => {
    for (const notify of listeners) {
      notify()
    }
  })
  expect(view.result.current.authStatus?.state).toBe('local')
  await act(async () => {
    first.resolve({ state: 'connected' })
    await hydration
    loadBridge()
  })
  expect(view.result.current.authStatus?.state).toBe('local')
  expect(authStatus).toHaveBeenCalledTimes(2)
})

// #78912: installing the bridge must not force a second read on an uneventful startup.
it('reads status once when the profile loads without an auth event', async () => {
  const authStatus = vi.fn().mockResolvedValue({ state: 'local' })
  vi.stubGlobal('api', {
    orcaProfiles: {
      authStatus,
      list: async () => ({ profiles: [], activeProfileId: null, multiProfileUi: false }),
      onAuthStatusChanged: () => () => {}
    }
  })
  useAppStore.setState({ orcaProfileAuthStatus: null })
  const view = renderHook(() => useIpcEvents())
  onTestFinished(() => {
    view.unmount()
    vi.unstubAllGlobals()
  })
  await act(async () => {
    await useAppStore.getState().fetchOrcaProfiles()
    loadBridge()
  })
  expect(authStatus).toHaveBeenCalledTimes(1)
})
