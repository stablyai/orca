import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../store'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { afterRequestWrites } from '../../request-write-scope'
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

function readDisk(directory: string): { browserTabsByWorktree?: Record<string, { id: string }[]> } {
  const reader = new ProfileStateSqliteAuthority(join(directory, 'profile-state.db'), 'topology')
  try {
    return JSON.parse(reader.readSerializedState() ?? '{}').workspaceSession ?? {}
  } finally {
    reader.close()
  }
}

async function open(seed = emptyTerminalSessionProfile()) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-mutation-batch-contracts-'))
  directories.push(directory)
  const opened = await openTopologyStoreWithAuthority(directory, seed)
  opened.authority.captures.length = 0
  /** Browser tab ids as a cold load (a relaunch after a crash) sees them. */
  const onDisk = (worktree = WT): string[] =>
    (readDisk(directory).browserTabsByWorktree?.[worktree] ?? []).map((tab) => tab.id)
  return { ...opened, directory, onDisk }
}

function openTab(store: Store, tabId: string, workspace = WT) {
  return store.applyLayoutCommand!({
    type: 'openBrowserTab',
    workspace,
    tabId,
    browserTabId: tabId,
    pageId: `${tabId}-page`
  })
}

const inMemory = (store: Store, worktree = WT) =>
  (store.getWorkspaceSession().browserTabsByWorktree?.[worktree] ?? []).map((tab) => tab.id)

describe('durable mutation batches: failures', () => {
  it('a mutation that throws does not take down the durable writes queued before it', async () => {
    // Before batching, tab-2 got its own write before the throwing mutation ran: it resolved and survived relaunch.
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const innocent = openTab(store, 'tab-2')
    const throwing = store.runDurableMutation(() => {
      throw new Error('mutation bug')
    })
    inFlight.finish.resolve()
    await first
    await expect(throwing).rejects.toThrow('mutation bug')

    await expect(innocent).resolves.toMatchObject({ ok: true })
    expect(onDisk()).toEqual(['tab-1', 'tab-2'])
  })

  it('a failed write leaves no rejected mutation applied: memory equals disk', async () => {
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const queued = [openTab(store, 'tab-2'), openTab(store, 'tab-3')]
    authority.failNextWrite(1)
    inFlight.finish.resolve()
    await first
    const settled = await Promise.allSettled(queued)

    const applied = [
      'tab-1',
      ...['tab-2', 'tab-3'].filter((_, i) => settled[i].status === 'fulfilled')
    ]
    expect(inMemory(store)).toEqual(applied)
    await store.flushPendingOrThrowAsync()
    expect(onDisk()).toEqual(applied)
  })

  it('a rejected open queued with a kept close is undone, so a later save cannot persist it', async () => {
    // Before batching, the open's own write failed and its rollback ran before the close applied.
    const { store, authority, onDisk } = await open()
    await openTab(store, 'tab-0')
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const rejectedOpen = openTab(store, 'tab-2')
    const keptClose = store.applyLayoutCommand!({
      type: 'closeTabs',
      workspace: WT,
      tabIds: ['tab-0']
    })
    authority.failNextWrite(1)
    inFlight.finish.resolve()
    await first

    await expect(rejectedOpen).rejects.toThrow('profile_state_write_failed')
    await expect(keptClose).resolves.toMatchObject({ ok: true })
    expect(inMemory(store)).toEqual(['tab-1'])
    // The close's write-later retry.
    await store.flushPendingOrThrowAsync()
    expect(onDisk()).toEqual(['tab-1'])
  })
})

describe('durable mutation batches: replies and reads', () => {
  it("a request's reply waits until its own batched mutation is on disk", async () => {
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    let replied = false
    const reply = afterRequestWrites(async () => {
      void openTab(store, 'tab-2')
      return 'reply'
    }).then((value) => {
      replied = true
      return { value, durable: onDisk() }
    })
    const batchWrite = authority.pause()
    inFlight.finish.resolve()
    await first
    await batchWrite.started.promise
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(replied).toBe(false)

    batchWrite.finish.resolve()
    await expect(reply).resolves.toEqual({ value: 'reply', durable: ['tab-1', 'tab-2'] })
  })

  it('a refusal in a request answers without waiting on a batch it shares a queue with', async () => {
    // Nothing written, so the reply may go at once; it must not be held up behind the writes of others.
    const { store, authority } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    void openTab(store, 'tab-2')
    const refused = afterRequestWrites(() =>
      store.applyLayoutCommand!({ type: 'closeTabs', workspace: WT, tabIds: ['missing-tab'] })
    )
    inFlight.finish.resolve()
    await first
    await expect(refused).resolves.toBeDefined()
  })

  it('a read queued between two batched mutations sees the first and not the second', async () => {
    const { store, authority, onDisk } = await open()
    const inFlight = authority.pause()
    const first = openTab(store, 'tab-1')
    await inFlight.started.promise
    const beforeBatch = inMemory(store)
    const opened = openTab(store, 'tab-2')
    const read = store.runDurableMutation(() => ({ value: inMemory(store), persist: false }))
    const closedAgain = store.applyLayoutCommand!({
      type: 'closeTabs',
      workspace: WT,
      tabIds: ['tab-2']
    })
    const reopened = openTab(store, 'tab-3')
    expect(inMemory(store)).toEqual(beforeBatch)
    inFlight.finish.resolve()
    await first

    await expect(opened).resolves.toMatchObject({ ok: true })
    await expect(read).resolves.toEqual(['tab-1', 'tab-2'])
    await expect(closedAgain).resolves.toMatchObject({ ok: true })
    await expect(reopened).resolves.toMatchObject({ ok: true })
    expect(inMemory(store)).toEqual(['tab-1', 'tab-3'])
    expect(onDisk()).toEqual(['tab-1', 'tab-3'])
  })
})

const WORKSPACES = 1_900

function seedWorkspaces(count: number): string {
  const state = JSON.parse(emptyTerminalSessionProfile())
  const meta = state.worktreeMeta[WT]
  const ids = Array.from({ length: count }, (_, i) => `${WT}/wt-${i}`)
  for (const [i, id] of ids.entries()) {
    state.worktreeMeta[id] = { ...meta, instanceId: `instance-${i}`, displayName: `wt-${i}` }
  }
  state.workspaceSession.browserTabsByWorktree = Object.fromEntries(
    ids.map((id, i) => [id, [{ id: `seed-${i}`, url: 'about:blank', title: 'seed' }]])
  )
  return JSON.stringify(state)
}

describe('durable mutation batches: burst at scale', () => {
  it(`50 layout commands at ${WORKSPACES} workspaces make few writes and lose none`, async () => {
    const { store, authority, onDisk } = await open(seedWorkspaces(WORKSPACES))
    expect(Object.keys(store.getWorkspaceSession().browserTabsByWorktree ?? {}).length).toBe(
      WORKSPACES
    )
    const ids = Array.from({ length: 50 }, (_, i) => `burst-${i}`)
    const outcomes = await Promise.all(ids.map((id) => openTab(store, id)))

    expect(outcomes.every((outcome) => outcome.ok)).toBe(true)
    expect(authority.captures.length).toBeLessThanOrEqual(2)
    expect(inMemory(store)).toEqual(ids)
    expect(onDisk()).toEqual(ids)
  }, 60_000)
})
