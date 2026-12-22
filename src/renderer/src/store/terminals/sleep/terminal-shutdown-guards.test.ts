import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeLayout, makeTab } from '../testing/terminal-tab.test-fixture'
import { createTerminalShutdownGuardController } from './terminal-shutdown-guards'

it('releases a stopped split when the last concurrent shutdown rolls back', () => {
  const store = createTestStore()
  const worktreeId = 'repo::/work'
  const tabs = [makeTab({ id: 'tab', worktreeId, ptyId: 'stopped' })]
  seedStore(store, {
    tabsByWorktree: { [worktreeId]: tabs },
    ptyIdsByTabId: { tab: ['stopped'] }
  })
  const guard = (keepIdentifiers: boolean) =>
    createTerminalShutdownGuardController({
      worktreeId,
      tabs,
      keepIdentifiers,
      exitGuardPtyIds: ['stopped'],
      rendererShutdownPtyIds: ['stopped'],
      runtimeOwnsRemotePtys: false,
      get: store.getState,
      set: store.setState
    })
  const cleanup = guard(false)
  const sleep = guard(true)
  cleanup.markShutdownPending()
  sleep.markShutdownPending()
  seedStore(store, {
    ptyIdsByTabId: { tab: ['stopped', 'live'] },
    terminalLayoutsByTabId: {
      tab: { ...makeLayout(), ptyIdsByLeafId: { left: 'stopped', right: 'live' } }
    }
  })

  cleanup.settlePartialRendererStop(['stopped'], 'shared')
  expect(store.getState().terminalLayoutsByTabId.tab?.ptyIdsByLeafId?.left).toBe('stopped')
  sleep.rollbackShutdown()

  expect(store.getState().ptyIdsByTabId.tab).toEqual(['live'])
  expect(store.getState().terminalLayoutsByTabId.tab?.ptyIdsByLeafId).toEqual({ right: 'live' })
})
