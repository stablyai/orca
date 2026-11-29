import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../store'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID as WT,
  openTopologyStoreWithAuthority
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

const directories: string[] = []

afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function openTab(store: Store, tabId: string) {
  return store.applyLayoutCommand!({
    type: 'openBrowserTab',
    workspace: WT,
    tabId,
    browserTabId: tabId,
    pageId: `${tabId}-page`
  })
}

describe('durable mutations with the layout owner switch off', () => {
  it('each queued mutation keeps its own write and its own failure, as before batching', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-mutation-batch-switch-off-'))
    directories.push(directory)
    const { store, authority } = await openTopologyStoreWithAuthority(
      directory,
      emptyTerminalSessionProfile()
    )
    authority.captures.length = 0
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const queued = [openTab(store, 'tab-2'), openTab(store, 'tab-3')]
    // Fails tab-2's write only when each mutation writes alone.
    authority.failNextWrite(1)
    inFlight.finish.resolve()
    await first
    const settled = await Promise.allSettled(queued)

    expect(settled.map((result) => result.status)).toEqual(['rejected', 'fulfilled'])
    expect(authority.captures).toHaveLength(3)
  })
})
