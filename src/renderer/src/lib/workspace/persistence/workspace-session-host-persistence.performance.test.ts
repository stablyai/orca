import { afterEach, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  applyWorkspaceSessionEntriesPatch,
  storedDifferently,
  type WorkspaceSessionEntriesPatch
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import * as relayWritePlan from './desktop-relay-write-plan'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { patchWorkspaceSessionByHost, type SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

// Perf contract (#46604): after main stored entries of its own, every save went whole again until the window reloaded.

const LARGE_FLEET_WORKTREES = 1_900
const MAIN_OWNED_KEY = 'main-owned-workspace'
const DEBOUNCE_MS = 150

afterEach(() => {
  vi.useRealTimers()
})

/** Entries a value carries to main: one per key of a keyed record, one per item, one per scalar. */
function entriesIn(value: unknown): number {
  if (Array.isArray(value)) {
    return value.length
  }
  return value !== null && typeof value === 'object' ? Object.keys(value).length : 1
}

function fieldEntries(fields: WorkspaceSessionPatch): number {
  return Object.values(fields).reduce<number>((sum, value) => sum + entriesIn(value), 0)
}

/** A main that stores each save and keeps an entry of its own in every keyed field, as its sleep
 *  records and layout ownership do, then reports what it stored differently. */
function normalizingMainSessionApi() {
  const sent = { writes: 0, entries: 0, bytes: 0 }
  let stored: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  const api: SessionApi = {
    get: async () => stored,
    patch: async () => {
      throw new Error('entries path only')
    },
    // Main-owned layouts send a layout change as the changed workspaces' view record.
    patchEntries: async (patch: WorkspaceSessionEntriesPatch, _hostId, _relays, view) => {
      sent.writes += 1
      sent.bytes += JSON.stringify(patch).length + (view ? JSON.stringify(view).length : 0)
      sent.entries += fieldEntries(patch.fields) + (view?.workspaces.length ?? 0)
      for (const change of Object.values(patch.entries)) {
        sent.entries += Object.keys(change?.set ?? {}).length + (change?.remove.length ?? 0)
      }
      const next: WorkspaceSessionState = {
        ...stored,
        ...applyWorkspaceSessionEntriesPatch(stored, patch)
      }
      for (const [field, value] of Object.entries(next)) {
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          Reflect.set(next, field, { ...value, [MAIN_OWNED_KEY]: { kept: 'by main' } })
        }
      }
      stored = next
      const differ = storedDifferently(stored, patch)
      return {
        status: 'applied',
        ...(differ.fields.length > 0 ? { normalizedFields: differ.fields } : {}),
        ...(Object.keys(differ.entries).length > 0 ? { normalizedEntries: differ.entries } : {})
      }
    }
  }
  return { api, sent }
}

/** A saved session for `size` worktrees, one tab each; `title` names worktree 7's tab. */
function fleetSessionPatch(size: number, title: string): WorkspaceSessionPatch {
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  for (let index = 0; index < size; index += 1) {
    const worktreeId = `${TEST_REPO.id}::/wt-${index}`
    const tab = makeTab({ id: `tab-${index}`, worktreeId, createdAt: 1, title: 'Terminal 1' })
    tabsByWorktree[worktreeId] = [index === 7 ? { ...tab, title } : tab]
  }
  return { activeTabId: 'tab-7', tabsByWorktree }
}

it('after main keeps entries of its own, a one-tab edit still sends only that workspace', async () => {
  const store = createTestStore()
  seedStore(store, {
    worktreesByRepo: {
      [TEST_REPO.id]: Array.from({ length: LARGE_FLEET_WORKTREES }, (_, index) =>
        makeWorktree({
          id: `${TEST_REPO.id}::/wt-${index}`,
          repoId: TEST_REPO.id,
          path: `/wt-${index}`
        })
      )
    }
  })
  const { api, sent } = normalizingMainSessionApi()
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const save = (title: string) =>
    patchWorkspaceSessionByHost(
      api,
      fleetSessionPatch(LARGE_FLEET_WORKTREES, title),
      store.getState(),
      acknowledged
    ).written

  // The first save goes whole, and main answers that it kept an entry the window doesn't have.
  await save('first')
  for (const title of ['second', 'third']) {
    const before = { ...sent }
    await save(title)

    expect(sent.writes - before.writes).toBe(1)
    expect(sent.entries - before.entries).toBe(1)
    // Every workspace's tabs resent would be hundreds of kilobytes.
    expect(sent.bytes - before.bytes).toBeLessThan(1_000)
  }
})

/** A session API that counts every entry sent, by the entries path or the whole-field fallback. */
function countingSessionApi() {
  const sent = { writes: 0, entries: 0 }
  const api: SessionApi = {
    get: async () => {
      throw new Error('not read in this flow')
    },
    patch: async (fields) => {
      sent.writes += 1
      sent.entries += fieldEntries(fields)
    },
    patchEntries: async ({ fields, entries }: WorkspaceSessionEntriesPatch) => {
      sent.writes += 1
      sent.entries += fieldEntries(fields)
      for (const change of Object.values(entries)) {
        sent.entries += Object.keys(change?.set ?? {}).length + (change?.remove.length ?? 0)
      }
      return { status: 'applied' }
    }
  }
  return { api, sent }
}

it('a local title save does not revisit SSH partitions that only carried worktree recency', async () => {
  vi.useFakeTimers()
  for (const size of [1, 10]) {
    const store = createTestStore()
    seedFleet(store, 20)
    const { api, sent } = countingSessionApi()
    const remoteRepos = Array.from({ length: size }, (_, index) => ({
      ...TEST_REPO,
      id: `remote-${index}`,
      path: `/remote-${index}`,
      connectionId: `target-${index}`
    }))
    store.setState({
      repos: [TEST_REPO, ...remoteRepos],
      lastVisitedAtByWorktreeId: Object.fromEntries(
        remoteRepos.map((repo) => [`${repo.id}::${repo.path}`, 42])
      ),
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries()
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(sent.writes).toBe(size + 1)
      const before = sent.writes
      store.getState().updateTabTitle('tab-7-b', '✳ Claude Code — Renamed')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(sent.writes - before).toBe(1)
    } finally {
      stop()
    }
  }
})

/** `size` worktrees with two tabs each, made by the store's createTab so unified tabs, groups and layouts exist. */
function seedFleet(store: ReturnType<typeof createTestStore>, size: number) {
  const worktrees = Array.from({ length: size }, (_, index) =>
    makeWorktree({
      id: `${TEST_REPO.id}::/wt-${index}`,
      repoId: TEST_REPO.id,
      path: `/wt-${index}`
    })
  )
  seedStore(store, {
    worktreesByRepo: { [TEST_REPO.id]: worktrees },
    activeWorktreeId: worktrees[7]!.id
  })
  for (const [index, worktree] of worktrees.entries()) {
    store.getState().createTab(worktree.id, undefined, undefined, { id: `tab-${index}-a` })
    store.getState().createTab(worktree.id, undefined, undefined, { id: `tab-${index}-b` })
  }
  store.getState().setActiveTab('tab-7-a')
  store.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
}

// Perf contract (#45731): a client without entries patches (the paired web client) built the host set
// that only entries writes use on every save.
async function hostSetsBuiltByWholeOnlySave(size: number) {
  vi.useFakeTimers()
  const store = createTestStore()
  const { api, sent } = countingSessionApi()
  const wholeOnly: SessionApi = { get: api.get, patch: api.patch }
  const hostSets = vi.spyOn(relayWritePlan, 'slicedHostIds')
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api: wholeOnly,
    acknowledged: new AcknowledgedWorkspaceSessionEntries(),
    debounceMs: DEBOUNCE_MS
  })
  try {
    seedFleet(store, size)
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.getState().updateTabTitle('tab-3-b', 'Claude Code — Renamed')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    return { hostSets: hostSets.mock.calls.length, writes: sent.writes }
  } finally {
    stop()
    hostSets.mockRestore()
  }
}

// The waste scales with hosts, not workspaces, so one fleet size covers it.
it('a client without entries patches builds no entries host set', async () => {
  expect(await hostSetsBuiltByWholeOnlySave(10)).toEqual({ hostSets: 0, writes: 2 })
})
