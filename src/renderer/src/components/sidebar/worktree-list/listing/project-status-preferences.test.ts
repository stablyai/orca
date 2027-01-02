import { afterEach, expect, it, vi } from 'vitest'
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
  const storage = stubPreferences(null)
  expect(readProjectStatusPreferences().size).toBe(0)
  storage.value = '{"project:a":["completed"]}'
  expect(readProjectStatusPreferences().get('project:a')).toEqual(new Set(['completed']))
  storage.value = null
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

const todo = { id: 'todo', label: 'Todo' }
const qa = { id: 'qa', label: 'QA' }
const shared = { id: 'shared', label: 'Shared' }
const peer = { id: 'peer', createdAt: 1, hostKeyFingerprint: 'first' }

type Catalog = Parameters<typeof createStatusCatalogObserver>[0]
function catalog(
  workspaceStatuses: Catalog['workspaceStatuses'],
  hostWorkspaceStatuses: Catalog['hostWorkspaceStatuses'] = {},
  runtimeEnvironments: Catalog['runtimeEnvironments'] = []
): Catalog {
  return {
    workspaceStatuses,
    hostWorkspaceStatuses,
    runtimeEnvironments,
    persistedUIReady: true,
    runtimeEnvironmentCatalogHydrated: true
  }
}

it('keeps a remote filter when startup replaces default columns before the host replies', () => {
  stubPreferences('{"repo:remote":["completed"],"repo:local":["qa"]}')
  const done = { id: 'completed', label: 'Done' }
  const observe = createStatusCatalogObserver({
    ...catalog([todo, done]),
    persistedUIReady: false
  })
  observe(catalog([todo, qa]))
  observe(catalog([todo], { peer: [done] }, [peer]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:remote', new Set(['completed'])]]))
})

it('defers local removals until paired hosts confirm which hidden statuses still exist', () => {
  stubPreferences('{"repo:remote":["qa"],"repo:local":["shared"]}')
  const peers = [peer, { ...peer, id: 'second', hostKeyFingerprint: 'second' }]
  const observe = createStatusCatalogObserver({
    ...catalog([todo, qa, shared]),
    runtimeEnvironmentCatalogHydrated: false
  })
  observe({ ...catalog([todo, qa]), runtimeEnvironmentCatalogHydrated: false })
  observe(catalog([todo, qa], {}, peers))
  observe(catalog([todo], {}, peers))
  expect(readProjectStatusPreferences().get('repo:remote')).toEqual(new Set(['qa']))
  observe(catalog([todo], { peer: [todo], second: [] }, peers))
  expect(readProjectStatusPreferences().get('repo:local')).toEqual(new Set(['shared']))
  observe(catalog([todo], { peer: [todo], second: [todo, qa] }, peers))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:remote', new Set(['qa'])]]))
})

it('resumes deferred removals after restart without dropping hidden statuses on a late host', () => {
  stubPreferences('{"repo:a":["qa","shared"],"repo:b":["other"]}')
  const observe = createStatusCatalogObserver(catalog([todo, qa, shared], {}, [peer]))
  observe(catalog([todo], {}, [peer]))
  setProjectStatusVisibility('repo:b', { id: 'todo', visible: false })

  const restart = createStatusCatalogObserver(catalog([todo]))
  const replacement = { ...peer, hostKeyFingerprint: 'replacement' }
  restart(catalog([todo], { peer: [todo] }, [replacement]))
  restart(catalog([todo], {}, [peer]))
  expect(readProjectStatusPreferences().get('repo:a')).toEqual(new Set(['qa', 'shared']))
  restart(catalog([todo], { peer: [shared] }, [peer]))
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['repo:a', new Set(['shared'])],
      ['repo:b', new Set(['other', 'todo'])]
    ])
  )
})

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
  const observe = createStatusCatalogObserver(catalog([todo, qa]))
  observe(catalog([todo]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:b', new Set(['completed'])]]))
  setProjectStatusVisibility('project:a', { id: 'qa', visible: false })
  setProjectStatusVisibility('project:b')
  expect(readProjectStatusPreferences()).toEqual(new Map([['project:a', new Set(['qa'])]]))
})

it('keeps hidden statuses across a host cache reset but forgets confirmed column removals', () => {
  stubPreferences('{"repo:a":["qa","shared"],"repo:b":["qa"]}')
  const workspaceStatuses = [shared]
  const observe = createStatusCatalogObserver(
    catalog(workspaceStatuses, { peer: [qa, shared] }, [peer])
  )
  observe(catalog(workspaceStatuses))
  observe(catalog(workspaceStatuses, { peer: [] }, [peer]))
  expect(readProjectStatusPreferences()).toEqual(
    new Map([
      ['repo:a', new Set(['qa', 'shared'])],
      ['repo:b', new Set(['qa'])]
    ])
  )
  observe(catalog(workspaceStatuses, { peer: [todo] }, [{ ...peer, createdAt: 2 }]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['shared'])]]))
})

it('lets a replacement peer delete a column its predecessor also had', () => {
  stubPreferences('{"repo:a":["qa","shared"]}')
  const workspaceStatuses = [todo]
  const replacement = { ...peer, hostKeyFingerprint: 'replacement' }
  const observe = createStatusCatalogObserver(
    catalog(workspaceStatuses, { peer: [qa, shared] }, [peer])
  )
  observe(catalog(workspaceStatuses, { peer: [shared] }, [replacement]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe(catalog(workspaceStatuses, { peer: workspaceStatuses }, [replacement]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa'])]]))
  observe(catalog(workspaceStatuses, {}, [peer]))
  observe(catalog(workspaceStatuses, { peer: [shared] }, [peer]))
  expect(readProjectStatusPreferences().size).toBe(0)
})

it('does not treat a replacement host or a shared column on a disconnected host as a deletion', () => {
  stubPreferences('{"repo:a":["qa","shared"]}')
  const workspaceStatuses = [todo]
  const first = { id: 'first', createdAt: 1, hostKeyFingerprint: 'a' }
  const second = { id: 'second', createdAt: 2, hostKeyFingerprint: 'b' }
  const observe = createStatusCatalogObserver(
    catalog(workspaceStatuses, { first: [qa, shared], second: [shared] }, [first, second])
  )
  observe(catalog(workspaceStatuses))
  observe(catalog(workspaceStatuses, { second: workspaceStatuses }, [second]))
  const replacement = { ...first, hostKeyFingerprint: 'replacement' }
  observe(
    catalog(workspaceStatuses, { first: workspaceStatuses, second: workspaceStatuses }, [
      replacement,
      second
    ])
  )
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe(
    catalog(
      [...workspaceStatuses],
      { first: [...workspaceStatuses], second: [...workspaceStatuses] },
      [{ ...replacement }, { ...second }]
    )
  )
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['qa', 'shared'])]]))
  observe(catalog(workspaceStatuses, { first: [qa, shared] }, [first]))
  observe(catalog(workspaceStatuses, { first: [shared] }, [first]))
  expect(readProjectStatusPreferences()).toEqual(new Map([['repo:a', new Set(['shared'])]]))
})
