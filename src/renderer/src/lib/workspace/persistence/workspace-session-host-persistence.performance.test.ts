import { afterEach, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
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
import * as hostSplit from './workspace-session-host-split'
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
async function hostSliceReadsForInitialSave(patchEntriesSupported: boolean) {
  vi.useFakeTimers()
  const store = createTestStore()
  const { api, sent } = countingSessionApi()
  const client: SessionApi = patchEntriesSupported ? api : { get: api.get, patch: api.patch }
  const hostSlices = vi.spyOn(hostSplit, 'nonLocalHostSessionEntries')
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api: client,
    acknowledged: new AcknowledgedWorkspaceSessionEntries(),
    debounceMs: DEBOUNCE_MS
  })
  try {
    seedFleet(store, 10)
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    return { hostReads: hostSlices.mock.calls.length, writes: sent.writes }
  } finally {
    stop()
    hostSlices.mockRestore()
  }
}

it('a client without entries patches builds no entries host set', async () => {
  expect(await hostSliceReadsForInitialSave(false)).toEqual({ hostReads: 1, writes: 1 })
  expect(await hostSliceReadsForInitialSave(true)).toEqual({ hostReads: 2, writes: 1 })
})

it('with 7 hydrated runtime partitions, a local title save uses the keyed path with 1 IPC and unchanged worktree refreshes send 0 IPCs', async () => {
  vi.useFakeTimers()
  const store = createTestStore()
  const runtimeHosts = Array.from({ length: 7 }, (_, i) => toRuntimeExecutionHostId(`env-${i + 1}`))
  const remoteRepos = runtimeHosts.map((hostId, i) => ({
    ...TEST_REPO,
    id: `rt-repo-${i}`,
    path: `/rt-repo-${i}`,
    executionHostId: hostId
  }))
  const worktrees = Array.from({ length: 20 }, (_, i) =>
    makeWorktree({ id: `${TEST_REPO.id}::/wt-${i}`, repoId: TEST_REPO.id, path: `/wt-${i}` })
  )
  seedStore(store, {
    repos: [TEST_REPO, ...remoteRepos],
    worktreesByRepo: {
      [TEST_REPO.id]: worktrees,
      ...Object.fromEntries(
        remoteRepos.map((repo) => [
          repo.id,
          [
            makeWorktree({
              id: `${repo.id}::/wt-0`,
              repoId: repo.id,
              path: '/wt-0',
              hostId: repo.executionHostId
            })
          ]
        ])
      )
    },
    hydratedRuntimeSessionHostIds: runtimeHosts,
    activeWorktreeId: worktrees[0]!.id
  })
  for (const [index, wt] of worktrees.entries()) {
    store.getState().createTab(wt.id, undefined, undefined, { id: `tab-${index}` })
  }
  store.setState({ workspaceSessionReady: true, hydrationSucceeded: true })

  const { api, sent } = countingSessionApi()
  const splitSpy = vi.spyOn(hostSplit, 'splitWorkspaceSessionByHost')
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api,
    acknowledged: new AcknowledgedWorkspaceSessionEntries(),
    debounceMs: DEBOUNCE_MS
  })
  try {
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    const initialWrites = sent.writes
    expect(initialWrites).toBe(8)

    splitSpy.mockClear()
    store.getState().updateTabTitle('tab-0', 'Claude Code — Keyed 1')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.getState().updateTabTitle('tab-0', 'Codex — Keyed 2')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    // Each durable title change writes only the local partition via the keyed path (0 full host splits, 0 untouched runtime IPCs).
    expect(splitSpy).not.toHaveBeenCalled()
    expect(sent.writes - initialWrites).toBe(2)

    // Unchanged worktree catalog refresh sends 0 IPCs across all 8 partitions.
    const beforeRefresh = sent.writes
    const currentWorktrees = store.getState().worktreesByRepo
    store.setState({
      worktreesByRepo: {
        ...currentWorktrees,
        [TEST_REPO.id]: [
          ...currentWorktrees[TEST_REPO.id]!,
          makeWorktree({ id: `${TEST_REPO.id}::/wt-new`, repoId: TEST_REPO.id, path: '/wt-new' })
        ]
      }
    })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(sent.writes - beforeRefresh).toBe(0)
  } finally {
    stop()
    splitSpy.mockRestore()
  }
})
