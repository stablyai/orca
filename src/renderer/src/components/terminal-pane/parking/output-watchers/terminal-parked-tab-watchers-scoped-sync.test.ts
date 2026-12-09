import { afterEach, describe, expect, it } from 'vitest'
import { syncParkedTerminalTabWatchersForWorkspaces } from './terminal-parked-tab-watchers'
import {
  disposeAllParkedTerminalWatchers,
  getParkedTerminalWatcherTabIds,
  parkedWatchersByTabId
} from './terminal-parked-watcher-registry'

const WORKTREE_ID = 'repo::/scoped'

function seedWatcher(tabId: string): void {
  parkedWatchersByTabId.set(tabId, {
    worktreeId: WORKTREE_ID,
    tabPtyId: `${WORKTREE_ID}@@${tabId}`,
    paneIdByPtyId: new Map([[`${WORKTREE_ID}@@${tabId}`, 1]]),
    disposersByPtyId: new Map()
  })
}

function syncLayer(tabIds: string[], liveTabIds: string[]): void {
  syncParkedTerminalTabWatchersForWorkspaces(
    new Map([
      [
        WORKTREE_ID,
        {
          tabs: tabIds.map((id) => ({ id, ptyId: `${WORKTREE_ID}@@${id}` })),
          parkedTabIds: new Set<string>(),
          liveTabIds: new Set(liveTabIds)
        }
      ]
    ])
  )
}

afterEach(() => {
  disposeAllParkedTerminalWatchers()
})

describe('group-scoped layers of one worktree', () => {
  it("keep each other's parked watchers and drop only a closed tab's", () => {
    seedWatcher('t1')
    seedWatcher('t2')

    syncLayer(['t1'], ['t1', 't2'])
    syncLayer(['t2'], ['t1', 't2'])
    expect(getParkedTerminalWatcherTabIds().sort()).toEqual(['t1', 't2'])

    // t1 closed: the main layer syncs nothing, and only the closed tab's watcher goes.
    syncLayer([], ['t2'])
    expect(getParkedTerminalWatcherTabIds()).toEqual(['t2'])
  })
})
