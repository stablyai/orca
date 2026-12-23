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

it('notifies onTabsChanged with post-mutation state across register, replacement, delete, and clear', () => {
  const snapshots: (string | undefined)[][] = []
  const tabs = new ElectronSidecarTabRegistry(() => {
    snapshots.push([...tabs.allPages()].map((p) => `${p.publicPageId}:${p.worktreeId ?? ''}`))
  })

  tabs.clear()
  const page = tabs.register('sidecar-1', 'public-1', 'workspace-a')
  // Replacing an existing public id with a new sidecar page emits once after maps are updated.
  const replaced = tabs.register('sidecar-2', 'public-1', 'workspace-b')
  // Deleting an already-evicted entry must not touch the replacement or notify.
  tabs.delete(page)
  expect(tabs.find('public-1')?.worktreeId).toBe('workspace-b')
  expect(snapshots).toEqual([['public-1:workspace-a'], ['public-1:workspace-b']])
  tabs.delete(replaced)
  tabs.delete(replaced)
  tabs.register('sidecar-3', 'public-3', 'workspace-a')
  tabs.clear()
  tabs.clear()

  expect(snapshots).toEqual([
    ['public-1:workspace-a'],
    ['public-1:workspace-b'],
    [],
    ['public-3:workspace-a'],
    []
  ])
})
