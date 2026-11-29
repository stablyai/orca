import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../store'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID as WT,
  openTopologyStoreWithAuthority
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const directories: string[] = []

afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function open() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-mutation-batches-'))
  directories.push(directory)
  const opened = await openTopologyStoreWithAuthority(directory, emptyTerminalSessionProfile())
  opened.authority.captures.length = 0
  /** Browser tab ids as a cold load of the database file sees them. */
  const onDisk = (): string[] => {
    const reader = new ProfileStateSqliteAuthority(join(directory, 'profile-state.db'), 'topology')
    try {
      const state = JSON.parse(reader.readSerializedState() ?? '{}')
      return (state.workspaceSession?.browserTabsByWorktree?.[WT] ?? []).map(
        (tab: { id: string }) => tab.id
      )
    } finally {
      reader.close()
    }
  }
  return { ...opened, onDisk }
}

function openTab(store: Store, tabId: string) {
  return store.applyLayoutCommand!({
    type: 'openBrowserTab',
    workspace: WT,
    tabId,
    browserTabId: tabId,
    pageId: `${tabId}-page`
  })
}

const inMemory = (store: Store) =>
  (store.getWorkspaceSession().browserTabsByWorktree?.[WT] ?? []).map((tab) => tab.id)

describe('durable mutations queued behind a write', () => {
  it('share one write, settle in order, and a crash before it loses only that batch', async () => {
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const queued = [openTab(store, 'tab-2'), openTab(store, 'tab-3')]
    const batchWrite = authority.pause()
    inFlight.finish.resolve()
    await first
    await batchWrite.started.promise

    // The batch is applied in memory but not yet durable: a crash now loses exactly it.
    expect(inMemory(store)).toEqual(['tab-1', 'tab-2', 'tab-3'])
    expect(onDisk()).toEqual(['tab-1'])

    batchWrite.finish.resolve()
    const outcomes = await Promise.all(queued)
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true])
    expect(authority.captures).toHaveLength(2)
    expect(onDisk()).toEqual(['tab-1', 'tab-2', 'tab-3'])
  })

  it('undoes a failed batch newest first, so memory and disk return to before it', async () => {
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const queued = [openTab(store, 'tab-2'), openTab(store, 'tab-3')]
    // tab-1's write succeeds; the batch's fails.
    authority.failNextWrite(1)
    inFlight.finish.resolve()

    await expect(first).resolves.toMatchObject({ ok: true })
    const settled = await Promise.allSettled(queued)
    expect(settled.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    expect(inMemory(store)).toEqual(['tab-1'])
    expect(onDisk()).toEqual(['tab-1'])
  })
})
