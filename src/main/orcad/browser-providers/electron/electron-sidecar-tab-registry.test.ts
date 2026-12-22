import { expect, it } from 'vitest'
import { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'

it('reports the worktree orcad tracks for sidecar tabs, popups and profile results', () => {
  const tabs = new ElectronSidecarTabRegistry()
  tabs.register('sidecar-page', 'public-page', 'workspace-a')

  expect(
    tabs.reconcileTabs([
      { browserPageId: 'sidecar-page', worktreeId: null },
      { browserPageId: 'popup', openerBrowserPageId: 'sidecar-page', worktreeId: null },
      { browserPageId: 'unscoped', worktreeId: null }
    ])
  ).toEqual([
    { browserPageId: 'public-page', worktreeId: 'workspace-a', index: 0 },
    {
      browserPageId: 'popup',
      openerBrowserPageId: 'public-page',
      worktreeId: 'workspace-a',
      index: 1
    },
    { browserPageId: 'unscoped', worktreeId: null, index: 2 }
  ])
  expect(
    tabs.rewriteResult({ browserPageId: 'sidecar-page', worktreeId: null, profileId: 'default' })
  ).toEqual({ browserPageId: 'public-page', worktreeId: 'workspace-a', profileId: 'default' })
})

it('notifies onTabsChanged once per inventory mutation across register, delete, replacement, and clear', () => {
  let changes = 0
  const tabs = new ElectronSidecarTabRegistry(() => {
    changes += 1
  })

  tabs.clear()
  expect(changes).toBe(0)

  const page = tabs.register('sidecar-1', 'public-1', 'workspace-a')
  expect(changes).toBe(1)

  // Replacing an existing public id with a new sidecar page emits once after maps are updated.
  const replaced = tabs.register('sidecar-2', 'public-1', 'workspace-b')
  expect(changes).toBe(2)
  expect(tabs.find('public-1')?.worktreeId).toBe('workspace-b')

  // Deleting an already-evicted entry is a no-op; deleting the live entry emits once.
  tabs.delete(page)
  expect(changes).toBe(2)
  tabs.delete(replaced)
  expect(changes).toBe(3)
  tabs.delete(replaced)
  expect(changes).toBe(3)

  tabs.register('sidecar-3', 'public-3', 'workspace-a')
  tabs.register('sidecar-4', 'public-4', 'workspace-a')
  expect(changes).toBe(5)

  tabs.clear()
  expect(changes).toBe(6)
  tabs.clear()
  expect(changes).toBe(6)
})
