import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ reconcile: vi.fn() }))
vi.mock('electron', async (original) => {
  const electron = await original<{ app: object }>()
  return { ...electron, app: { ...electron.app, isPackaged: true, getVersion: () => '1.0.0' } }
})
vi.mock('../orca-profiles/profile-index-store', () => ({ ensureActiveOrcaProfile: () => ({}) }))
vi.mock('../cli/wsl/wsl-cli-registration-reconciliation', () => ({
  reconcileManagedWslCliRegistrations: mocks.reconcile,
  logWslCliReconciliationResults: () => {}
}))

import { initializeDesktopProfile } from './desktop-start-shared'
import { mainProcessState as state } from './main-process-state'

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.restoreAllMocks()
})

// Git commands in a WSL workspace would race a launcher that is still being rewritten.
it('holds Git for a WSL repair that starts after the first window, and lets go when it fails', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const windowOpen = Promise.withResolvers<void>()
  const repair = Promise.withResolvers<never>()
  mocks.reconcile.mockReturnValue(repair.promise)
  const gitMayRun = vi.fn()

  await initializeDesktopProfile('/profile', windowOpen.promise)
  const gitWait = state.managedWslCliStartupBarrierReady.then(gitMayRun)
  expect(state.managedWslCliReconciliationStatus).toBe('pending')
  expect(mocks.reconcile).not.toHaveBeenCalled()

  windowOpen.resolve()
  await vi.waitFor(() => expect(mocks.reconcile).toHaveBeenCalledOnce())
  expect(gitMayRun).not.toHaveBeenCalled()

  repair.reject(new Error('unreadable'))
  await gitWait
  expect(state.managedWslCliReconciliationStatus).toBe('failed')
})
