import { afterEach, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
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
    setWorkspaceStatuses([{ id: 'qa', label: 'QA' }])
    setWorkspaceStatuses([{ id: 'qa', label: 'Renamed' }])

    if (order === 'success first') {
      first.resolve()
      await first.promise
      expect(store.getState().workspaceStatuses[0]?.label).toBe('Renamed')
    }
    second.reject(new Error('offline'))
    await second.promise.catch(() => {})
    if (order === 'failure first') {
      first.resolve()
      await first.promise
    }
    expect(store.getState().workspaceStatuses[0]?.label).toBe('QA')
    expect(store.getState().committedWorkspaceStatuses[0]?.label).toBe('QA')
  }
)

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
})
