import { expect, it, vi } from 'vitest'
import { setFullWindowBroadcaster } from '../../host/full-window-broadcast-port'
import * as maintenance from '../../git/refs/maintenance/local-repo-ref-maintenance'
import { installRepoMaintenanceIdleGate } from '../../workspaces/catalog/repo-maintenance-idle-gate'
import { notifyWatchedWorktreeCatalogSettled } from './listing/watched-worktree-catalog-notification'

vi.mock('electron', () => {
  throw new Error('Worktree handlers loaded Electron')
})
vi.mock('../../window/app-window-routing', () => {
  throw new Error('Worktree handlers installed desktop routing')
})

it('loads every worktree handler and base watcher without desktop APIs', async () => {
  await Promise.all([
    import('./listing/register-detected-worktree-handlers'),
    import('./listing/register-worktree-catalog-handlers'),
    import('./listing/register-host-catalog-handlers'),
    import('./listing/register-sparse-checkout-cache-invalidation'),
    import('./create/register-review-base-handlers'),
    import('./create/register-worktree-create-handlers'),
    import('./create/register-worktree-prefetch-handler'),
    import('./metadata/register-branch-auto-rename-retry-handlers'),
    import('./metadata/register-worktree-metadata-handlers'),
    import('./removal/register-worktree-forget-handlers'),
    import('./removal/register-worktree-removal-handlers'),
    import('./sleep/register-worktree-sleep-handlers'),
    import('./creation/worktree-base-directory-watcher')
  ])
})

it('limits settled desktop refreshes to the supplied window and broadcasts without one', () => {
  const messages: unknown[] = []
  const makeWindow = (id: number) => ({
    isDestroyed: () => false,
    webContents: {
      id,
      isDestroyed: () => false,
      send: (...args: unknown[]) => messages.push([id, ...args])
    }
  })
  const main = makeWindow(1)
  const windows = [main, makeWindow(2)]
  setFullWindowBroadcaster((_fallback, channel, ...args) => {
    for (const window of windows) {
      window.webContents.send(channel, ...args)
    }
    return windows.length
  })
  try {
    notifyWatchedWorktreeCatalogSettled(main, 'desktop')
    notifyWatchedWorktreeCatalogSettled(null, 'backend')
    main.isDestroyed = () => true
    notifyWatchedWorktreeCatalogSettled(main, 'closed')
  } finally {
    setFullWindowBroadcaster(null)
  }
  expect(messages).toEqual([
    [1, 'worktrees:changed', { repoId: 'desktop' }],
    [1, 'worktrees:changed', { repoId: 'backend' }],
    [2, 'worktrees:changed', { repoId: 'backend' }]
  ])
})

it('gates both maintenance paths on battery and releases the power subscription at shutdown', async () => {
  const probes = vi.spyOn(maintenance, 'setRepoMaintenanceActivityProbe')
  const listeners = new Set<() => void>()
  let battery = true
  const inputs = { isQuitting: () => false, getWorkingAgentCount: () => 0 }
  const dispose = installRepoMaintenanceIdleGate({
    ...inputs,
    isOnBatteryPower: () => battery,
    subscribeBattery(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  try {
    const [busy, packBusy] = probes.mock.calls[0]
    expect(listeners.size).toBe(1)
    expect([busy?.(), packBusy?.()]).toEqual([true, true])
    battery = false
    expect([busy?.(), packBusy?.()]).toEqual([false, false])
  } finally {
    await dispose()
    probes.mockRestore()
  }
  expect(listeners.size).toBe(0)
  await installRepoMaintenanceIdleGate(inputs)()
})
