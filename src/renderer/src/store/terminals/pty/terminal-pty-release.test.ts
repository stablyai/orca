import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

const WT = 'repo::/wt'

function seedTab(tabPtyId: string, ptyIds: string[]) {
  const store = createTestStore()
  seedStore(store, {
    tabsByWorktree: { [WT]: [makeTab({ id: 'tab', worktreeId: WT, ptyId: tabPtyId })] },
    ptyIdsByTabId: { tab: ptyIds }
  })
  return store
}

const tabPtyId = (store: ReturnType<typeof createTestStore>) =>
  store.getState().tabsByWorktree[WT]?.[0]?.ptyId

it('keeps tab.ptyId on its live PTY when a split exits, even when that PTY is not last in the list', () => {
  // Out of order: a restore or replacement left the tab's PTY first among later split PTYs.
  const store = seedTab('pty-b', ['pty-b', 'pty-a', 'pty-c'])
  store.getState().clearTabPtyId('tab', 'pty-c')
  expect(tabPtyId(store)).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 'pty-b' : 'pty-a')
})

it('falls back to the last remaining PTY when the tab PTY itself exits', () => {
  const store = seedTab('pty-b', ['pty-b', 'pty-a', 'pty-c'])
  store.getState().clearTabPtyId('tab', 'pty-b')
  expect(tabPtyId(store)).toBe('pty-c')
})
