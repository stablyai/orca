import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createWebUiApi } from '@/web/preload-api/preferences/web-ui-api'
import * as runtime from '@/web/runtime/client/web-runtime-calls'
import * as session from '@/web/runtime/client/web-runtime-session'
import {
  createStatusCatalogObserver,
  parseProjectStatusPreferences,
  readProjectStatusPreferences,
  setProjectStatusVisibility
} from './project-status-preferences'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('recovers valid project filters when a neighboring persisted entry is corrupt', () => {
  const saved = '{"project:a":["todo",null,"todo",4],"project:b":"completed","repo:c":["QA"]}'
  expect(parseProjectStatusPreferences(saved)).toEqual(
    new Map([
      ['project:a', new Set(['todo'])],
      ['repo:c', new Set(['QA'])]
    ])
  )
  expect(parseProjectStatusPreferences('{"project:a":')).toEqual(new Map())
})

it('reads another window’s changes between shortcut calculations without a subscriber', () => {
  let stored: string | null = null
  vi.stubGlobal('localStorage', { getItem: () => stored })
  expect(readProjectStatusPreferences().size).toBe(0)
  stored = '{"project:a":["completed"]}'
  expect(readProjectStatusPreferences().get('project:a')).toEqual(new Set(['completed']))
  stored = null
  expect(readProjectStatusPreferences().size).toBe(0)
})

function stubPreferences(initial: string | null) {
  const storage = {
    value: initial,
    getItem: () => storage.value,
    setItem: (_key: string, value: string) => {
      storage.value = value
    },
    removeItem: () => {
      storage.value = null
    }
  }
  vi.stubGlobal('localStorage', storage)
  return storage
}

it('preserves another window’s changes when toggling, deleting a status and resetting one project', () => {
  const storage = stubPreferences(null)
  setProjectStatusVisibility('project:a', { id: 'todo', visible: false })
  storage.value = '{"project:a":["todo","qa"],"project:b":["qa","completed"]}'
  setProjectStatusVisibility('project:a', { id: 'todo', visible: true })
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['project:a', new Set(['qa'])],
      ['project:b', new Set(['qa', 'completed'])]
    ])
  )
  const todo = { id: 'todo', label: 'Todo' }
  const observe = createStatusCatalogObserver({
    committedWorkspaceStatuses: [todo, { id: 'qa', label: 'QA' }],
    hostWorkspaceStatuses: {},
    runtimeEnvironments: []
  })
  observe({
    committedWorkspaceStatuses: [todo],
    hostWorkspaceStatuses: {},
    runtimeEnvironments: []
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:b', new Set(['completed'])]]))
  setProjectStatusVisibility('project:a', { id: 'qa', visible: false })
  setProjectStatusVisibility('project:b')
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:a', new Set(['qa'])]]))
})

it.each(['success first', 'failure first'])(
  'rolls back only the failed status edit (%s)',
  async (order) => {
    const store = createTestStore()
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const setWithAck = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    vi.stubGlobal('window', { api: { ui: { setWithAck } } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { setWorkspaceStatuses } = store.getState()
    const added = setWorkspaceStatuses([{ id: 'qa', label: 'QA' }])
    const renamed = setWorkspaceStatuses([{ id: 'qa', label: 'Renamed' }])

    if (order === 'success first') {
      first.resolve()
      expect(await added).toBe(true)
      expect(store.getState().workspaceStatuses[0]?.label).toBe('Renamed')
    }
    second.reject(new Error('offline'))
    expect(await renamed).toBe(false)
    if (order === 'failure first') {
      first.resolve()
      expect(await added).toBe(true)
    }
    expect(store.getState().workspaceStatuses[0]?.label).toBe('QA')
    expect(store.getState().committedWorkspaceStatuses[0]?.label).toBe('QA')
  }
)

it('commits a pending deletion after a pre-deletion snapshot hydrates', async () => {
  const store = createTestStore()
  const ack = Promise.withResolvers<void>()
  vi.stubGlobal('window', {
    location: { protocol: 'file:', href: 'file:///index.html' },
    api: { ui: { set: async () => undefined, setWithAck: () => ack.promise } }
  })
  const todo = { id: 'todo', label: 'Todo' }
  const old = { ...getDefaultUIState(), workspaceStatuses: [todo, { id: 'qa', label: 'QA' }] }
  store.getState().hydratePersistedUI(old)
  const saving = store.getState().setWorkspaceStatuses([todo])
  store.getState().hydratePersistedUI(old)
  expect(store.getState().workspaceStatuses.map(({ id }) => id)).toEqual(['todo'])
  expect(store.getState().committedWorkspaceStatuses.map(({ id }) => id)).toEqual(['todo', 'qa'])
  ack.resolve()
  expect(await saving).toBe(true)
  expect(store.getState().committedWorkspaceStatuses.map(({ id }) => id)).toEqual(['todo'])
})

it('keeps a failed relocation eligible for retry without undoing a later drag', async () => {
  const store = createTestStore()
  const row = makeWorktree({ id: 'repo1::/tmp/wt', repoId: 'repo1', workspaceStatus: 'qa' })
  seedStore(store, { worktreesByRepo: { repo1: [row] } })
  const first = Promise.withResolvers<void>()
  const retry = Promise.withResolvers<typeof row>()
  const updateMeta = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
  vi.stubGlobal('window', { api: { worktrees: { updateMeta } } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const relocate = () =>
    store.getState().updateWorktreeMeta(
      row.id,
      { workspaceStatus: 'todo' },
      {
        executionHostId: 'local',
        shouldApply: (current) => current?.workspaceStatus === 'qa'
      }
    )
  const status = () => store.getState().getKnownWorktreeById(row.id, 'local')?.workspaceStatus
  const saving = relocate()
  first.reject(new Error('offline'))
  expect((await saving).ok).toBe(false)
  expect(status()).toBe('qa')
  const retrying = relocate()
  const moved = { ...row, workspaceStatus: 'todo', workspaceStatusRevision: 1 }
  retry.resolve(moved)
  expect((await retrying).ok).toBe(true)
  expect(status()).toBe('todo')

  const late = Promise.withResolvers<typeof row>()
  updateMeta.mockReturnValueOnce(late.promise)
  seedStore(store, { worktreesByRepo: { repo1: [row] } })
  const pending = relocate()
  seedStore(store, { worktreesByRepo: { repo1: [{ ...row, workspaceStatus: 'done' }] } })
  late.resolve(moved)
  expect((await pending).ok).toBe(true)
  expect(status()).toBe('done')

  seedStore(store, { worktreesByRepo: { repo1: [row] } })
  vi.spyOn(store.getState(), 'fetchWorktrees').mockResolvedValue(false)
  updateMeta.mockResolvedValueOnce({ ...row, instanceId: 'replacement' })
  expect((await relocate()).ok).toBe(false)
  expect(status()).toBe('qa')
})

function stubWebStorage() {
  const storage = new Map<string, string>()
  vi.stubGlobal('window', {
    location: { protocol: 'https:', href: 'https://localhost/' },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    }
  })
  const rpc = vi.fn<() => Promise<unknown>>().mockRejectedValue(new Error('offline'))
  vi.spyOn(runtime, 'callRuntimeEnvelope').mockImplementation(async () => {
    const result = await rpc()
    const runtimeId =
      result && typeof result === 'object' && 'runtimeId' in result
        ? String(result.runtimeId)
        : 'host'
    return { id: 'test', ok: true, result, _meta: { runtimeId } }
  })
  return rpc
}

it('confirms a lost deletion reply only from a successful host read', async () => {
  const rpc = stubWebStorage()
  const ui = createWebUiApi()
  Object.assign(window, { api: { ui } })
  const store = createTestStore()
  const todo = { id: 'todo', label: 'Todo' }
  const before = [todo, { id: 'qa', label: 'QA' }]
  store.setState({ workspaceStatuses: before, committedWorkspaceStatuses: before })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await store.getState().setWorkspaceStatuses([todo])).toBe(false)
  expect(await store.getState().refreshWorkspaceStatuses()).toBe(false)
  expect(store.getState().committedWorkspaceStatuses).toEqual(before)
  rpc.mockResolvedValueOnce({ ui: { workspaceStatuses: [todo] } })
  expect(await store.getState().refreshWorkspaceStatuses()).toBe(true)
  expect(store.getState().committedWorkspaceStatuses.map(({ id }) => id)).toEqual(['todo'])
})

it('keeps only acknowledged status edits in the offline catalog across late replies', async () => {
  const rpc = stubWebStorage()
  const staleRead = Promise.withResolvers<unknown>()
  const first = Promise.withResolvers<unknown>()
  rpc
    .mockReturnValueOnce(staleRead.promise)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({})
  const ui = createWebUiApi()
  const todo = { id: 'todo', label: 'Todo' }
  const qa = { id: 'qa', label: 'QA' }
  if (!ui.setWithAck) {
    throw new Error('Missing acknowledged UI writes')
  }
  const reading = ui.get()
  const earlier = ui.setWithAck({ workspaceStatuses: [todo] })
  await ui.setWithAck({ workspaceStatuses: [todo, qa] })
  first.resolve({})
  await earlier
  staleRead.resolve({ ui: { workspaceStatuses: [todo], sidebarWidth: 315 } })
  expect(await reading).toMatchObject({ workspaceStatuses: [todo, qa], sidebarWidth: 315 })
  expect((await ui.get()).workspaceStatuses).toEqual([todo, qa])
  await expect(ui.setWithAck({ workspaceStatuses: [todo] })).rejects.toThrow('offline')
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual([todo, qa])
})

it('keeps the latest catalog across overlapping reads and a save from another tab', async () => {
  const rpc = stubWebStorage()
  const ui = createWebUiApi()
  const todo = { id: 'todo', label: 'Todo' }
  const qa = { id: 'qa', label: 'QA' }
  const slow = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ ui: { workspaceStatuses: [qa] } })
  const reading = ui.get()
  expect((await ui.get()).workspaceStatuses).toEqual([qa])
  slow.resolve({ ui: { workspaceStatuses: [todo] } })
  expect((await reading).workspaceStatuses).toEqual([qa])

  const delayed = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce({})
  const pending = ui.get()
  await createWebUiApi().setWithAck?.({ workspaceStatuses: [qa] })
  delayed.resolve({ ui: { workspaceStatuses: [todo] } })
  expect((await pending).workspaceStatuses).toEqual([qa])
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual([qa])
})

it.each([
  [1, 2, 'done'],
  [3, 2, 'qa']
] as const)(
  'orders a delayed write at host revision %i against a read at %i',
  async (write, read, expected) => {
    const rpc = stubWebStorage()
    const delayed = Promise.withResolvers<unknown>()
    const qa = [{ id: 'qa', label: 'QA' }]
    const done = [{ id: 'done', label: 'Done' }]
    rpc.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce({
      ui: { workspaceStatuses: done },
      workspaceStatusesRevision: { startedAt: 100, sequence: read }
    })
    const store = createTestStore()
    Object.assign(window, { api: { ui: createWebUiApi() } })
    const pending = store.getState().setWorkspaceStatuses(qa)
    await createWebUiApi().get()
    delayed.resolve({
      ui: { workspaceStatuses: qa },
      workspaceStatusesRevision: { startedAt: 100, sequence: write }
    })
    expect(await pending).toBe(true)
    expect(store.getState().committedWorkspaceStatuses[0]?.id).toBe(expected)
    expect((await createWebUiApi().get()).workspaceStatuses?.[0]?.id).toBe(expected)
  }
)

it.each([90, 100])(
  'accepts a restart at %i without replaying the previous process save',
  async (start) => {
    const rpc = stubWebStorage()
    const reply = (runtimeId: string, startedAt: number, sequence: number, id: string) => ({
      ui: { workspaceStatuses: [{ id, label: id }] },
      runtimeId,
      workspaceStatusesRevision: { startedAt, sequence }
    })
    const old = createWebUiApi()
    const delayed = Promise.withResolvers<unknown>()
    rpc.mockResolvedValueOnce(reply('A', 100, 500, 'old')).mockReturnValueOnce(delayed.promise)
    await old.get()
    const pending = old.setWithAck?.({ workspaceStatuses: [{ id: 'stale', label: 'stale' }] })
    const current = createWebUiApi()
    rpc.mockResolvedValueOnce(reply('B', start, 1, 'new'))
    expect((await current.get()).workspaceStatuses?.[0]?.id).toBe('new')
    const saved = reply('B', start, 2, 'saved')
    rpc.mockResolvedValueOnce(saved)
    await current.setWithAck?.(saved.ui)
    delayed.resolve(reply('A', 100, 501, 'stale'))
    await pending
    expect(old.acknowledgedWorkspaceStatuses?.()[0]?.id).toBe('saved')
  }
)

it('upgrades a saved catalog without a process id after clock rollback', async () => {
  const rpc = stubWebStorage()
  window.localStorage.setItem(
    'orca.web.workspaceStatuses.v1:unpaired',
    JSON.stringify({
      revision: { startedAt: 100, sequence: 502 },
      statuses: [{ id: 'old', label: 'Old' }],
      read: 5,
      write: 2
    })
  )
  const ui = createWebUiApi()
  expect(ui.acknowledgedWorkspaceStatuses?.()[0]?.id).toBe('old')
  const statuses = [{ id: 'todo', label: 'Todo' }]
  rpc.mockResolvedValueOnce({
    runtimeId: 'B',
    ui: { workspaceStatuses: statuses },
    workspaceStatusesRevision: { startedAt: 99, sequence: 1 }
  })
  expect(await ui.readHostWorkspaceStatuses?.()).toEqual(statuses)
})

it.each([true, false])(
  'accepts a reconnected request after a later tab read the old process (warm cache: %s)',
  async (warm) => {
    const rpc = stubWebStorage()
    const delayed = Promise.withResolvers<unknown>()
    const online = createWebUiApi()
    const waiting = createWebUiApi()
    const previous = { runtimeId: 'A', ui: { workspaceStatuses: [{ id: 'qa', label: 'QA' }] } }
    if (warm) {
      rpc.mockResolvedValueOnce(previous)
      await online.get()
    }
    rpc.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(previous)
    const pending = waiting.readHostWorkspaceStatuses?.()
    await online.get()
    const statuses = [{ id: 'todo', label: 'Todo' }]
    const current = { runtimeId: 'B', ui: { workspaceStatuses: statuses } }
    rpc.mockResolvedValueOnce(current)
    delayed.resolve(current)
    expect(await pending).toEqual(statuses)
    expect(online.acknowledgedWorkspaceStatuses?.()).toEqual(statuses)
  }
)

it('keeps a legacy host read when the previous versioned process acknowledges a save late', async () => {
  const rpc = stubWebStorage()
  const delayed = Promise.withResolvers<unknown>()
  const statuses = [{ id: 'todo', label: 'Todo' }]
  rpc
    .mockResolvedValueOnce({ runtimeId: 'A', ui: { workspaceStatuses: statuses } })
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ runtimeId: 'B', ui: { workspaceStatuses: statuses } })
  await createWebUiApi().get()
  const pending = createWebUiApi().setWithAck?.({ workspaceStatuses: [{ id: 'qa', label: 'QA' }] })
  await createWebUiApi().get()
  delayed.resolve({ runtimeId: 'A', workspaceStatusesRevision: { startedAt: 100, sequence: 501 } })
  await pending
  expect(createWebUiApi().acknowledgedWorkspaceStatuses?.()).toEqual(statuses)
})

it('rechecks overlapping replies from a legacy host before caching a delayed write', async () => {
  const rpc = stubWebStorage()
  const delayed = Promise.withResolvers<unknown>()
  const done = [{ id: 'done', label: 'Done' }]
  rpc
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ ui: { workspaceStatuses: [{ id: 'todo', label: 'Todo' }] } })
    .mockResolvedValueOnce({ ui: { workspaceStatuses: done } })
  const pending = createWebUiApi().setWithAck?.({ workspaceStatuses: [{ id: 'qa', label: 'QA' }] })
  await createWebUiApi().get()
  delayed.resolve({})
  await pending
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual(done)
})

it('keeps the newer save when an earlier tab receives its acknowledgement last', async () => {
  const rpc = stubWebStorage()
  const first = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(first.promise).mockResolvedValueOnce({})
  const earlier = createWebUiApi().setWithAck?.({ workspaceStatuses: [{ id: 'qa', label: 'QA' }] })
  await createWebUiApi().setWithAck?.({ workspaceStatuses: [{ id: 'done', label: 'Done' }] })
  first.resolve({})
  await earlier
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual([{ id: 'done', label: 'Done' }])
})

it('accepts the newer tab read even if the other tab populated the cache first', async () => {
  const rpc = stubWebStorage()
  const later = Promise.withResolvers<unknown>()
  rpc
    .mockResolvedValueOnce({ ui: { workspaceStatuses: [{ id: 'qa', label: 'QA' }] } })
    .mockReturnValueOnce(later.promise)
  const first = createWebUiApi().get()
  const second = createWebUiApi().get()
  await first
  later.resolve({ ui: { workspaceStatuses: [{ id: 'done', label: 'Done' }] } })
  expect((await second).workspaceStatuses).toEqual([{ id: 'done', label: 'Done' }])
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual([{ id: 'done', label: 'Done' }])
})

it('isolates offline catalogs when a host is re-paired under the same id', async () => {
  const rpc = stubWebStorage()
  const host = {
    id: 'peer',
    name: 'Peer',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: 'ws',
    pairingRevision: 1
  }
  const active = vi.spyOn(session, 'requireActiveEnvironmentOrNull').mockReturnValue(host)
  const ui = createWebUiApi()
  rpc.mockResolvedValueOnce({ ui: { workspaceStatuses: [{ id: 'custom', label: 'First' }] } })
  await ui.get()
  active.mockReturnValue({ ...host, pairingRevision: 2 })
  expect((await ui.get()).workspaceStatuses?.map(({ id }) => id)).not.toContain('custom')
  rpc.mockResolvedValueOnce({})
  await ui.setWithAck?.({ workspaceStatuses: [{ id: 'second', label: 'Second' }] })
  active.mockReturnValue(host)
  expect((await createWebUiApi().get()).workspaceStatuses).toEqual([
    { id: 'custom', label: 'First' }
  ])
})

it('uses confirmed status updates and fresh host reads when browser storage is full', async () => {
  const rpc = stubWebStorage()
  const ui = createWebUiApi()
  const todo = { id: 'todo', label: 'Todo' }
  const qa = { id: 'qa', label: 'QA' }
  rpc.mockResolvedValueOnce({}).mockResolvedValueOnce({ ui: { workspaceStatuses: [qa] } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
    throw new Error('Quota exceeded')
  })
  await ui.setWithAck?.({ workspaceStatuses: [todo] })
  expect((await ui.get()).workspaceStatuses).toEqual([qa])
  expect((await ui.get()).workspaceStatuses).toEqual([qa])
})

it('keeps project choices when a provisional column removal is rolled back', () => {
  stubPreferences('{"repo:a":["qa"],"repo:b":["qa"]}')
  const todo = { id: 'todo', label: 'Todo' }
  const committedWorkspaceStatuses = [todo, { id: 'qa', label: 'QA' }]
  const saved = {
    workspaceStatuses: committedWorkspaceStatuses,
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: {},
    runtimeEnvironments: []
  }
  const observe = createStatusCatalogObserver(saved)
  const pending = { ...saved, workspaceStatuses: [todo] }
  observe(pending)
  observe(saved)
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['repo:a', new Set(['qa'])],
      ['repo:b', new Set(['qa'])]
    ])
  )
})

it('keeps hidden statuses across a host cache reset but forgets confirmed column removals', () => {
  stubPreferences('{"repo:a":["qa","shared"],"repo:b":["qa"]}')
  const qa = { id: 'qa', label: 'QA' }
  const shared = { id: 'shared', label: 'Shared' }
  const committedWorkspaceStatuses = [shared]
  const peer = { id: 'peer', createdAt: 1, hostKeyFingerprint: 'first' }
  const observe = createStatusCatalogObserver({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: [qa, shared] },
    runtimeEnvironments: [peer]
  })
  observe({ committedWorkspaceStatuses, hostWorkspaceStatuses: {}, runtimeEnvironments: [] })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: [] },
    runtimeEnvironments: [peer]
  })
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['repo:a', new Set(['qa', 'shared'])],
      ['repo:b', new Set(['qa'])]
    ])
  )
  observe({
    committedWorkspaceStatuses,
    runtimeEnvironments: [{ ...peer, createdAt: 2 }],
    hostWorkspaceStatuses: { peer: [{ id: 'todo', label: 'Todo' }] }
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['shared'])]]))
})

it('lets a replacement peer delete a column its predecessor also had', () => {
  stubPreferences('{"repo:a":["qa","shared"]}')
  const qa = { id: 'qa', label: 'QA' }
  const shared = { id: 'shared', label: 'Shared' }
  const committedWorkspaceStatuses = [{ id: 'todo', label: 'Todo' }]
  const peer = { id: 'peer', createdAt: 1, hostKeyFingerprint: 'first' }
  const replacement = { ...peer, hostKeyFingerprint: 'replacement' }
  const observe = createStatusCatalogObserver({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: [qa, shared] },
    runtimeEnvironments: [peer]
  })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: [shared] },
    runtimeEnvironments: [replacement]
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: committedWorkspaceStatuses },
    runtimeEnvironments: [replacement]
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa'])]]))
  observe({ committedWorkspaceStatuses, hostWorkspaceStatuses: {}, runtimeEnvironments: [peer] })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { peer: [shared] },
    runtimeEnvironments: [peer]
  })
  expect(readProjectStatusPreferences().size).toBe(0)
})

it('does not treat a replacement host or a shared column on a disconnected host as a deletion', () => {
  stubPreferences('{"repo:a":["qa","shared"]}')
  const qa = { id: 'qa', label: 'QA' }
  const shared = { id: 'shared', label: 'Shared' }
  const committedWorkspaceStatuses = [{ id: 'todo', label: 'Todo' }]
  const first = { id: 'first', createdAt: 1, hostKeyFingerprint: 'a' }
  const second = { id: 'second', createdAt: 2, hostKeyFingerprint: 'b' }
  const observe = createStatusCatalogObserver({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { first: [qa, shared], second: [shared] },
    runtimeEnvironments: [first, second]
  })
  observe({ committedWorkspaceStatuses, hostWorkspaceStatuses: {}, runtimeEnvironments: [] })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { second: committedWorkspaceStatuses },
    runtimeEnvironments: [second]
  })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: {
      first: committedWorkspaceStatuses,
      second: committedWorkspaceStatuses
    },
    runtimeEnvironments: [{ ...first, hostKeyFingerprint: 'replacement' }, second]
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe({
    committedWorkspaceStatuses: [...committedWorkspaceStatuses],
    hostWorkspaceStatuses: {
      first: [...committedWorkspaceStatuses],
      second: [...committedWorkspaceStatuses]
    },
    runtimeEnvironments: [{ ...first, hostKeyFingerprint: 'replacement' }, { ...second }]
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { first: [qa, shared] },
    runtimeEnvironments: [first]
  })
  observe({
    committedWorkspaceStatuses,
    hostWorkspaceStatuses: { first: [shared] },
    runtimeEnvironments: [first]
  })
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['shared'])]]))
})
