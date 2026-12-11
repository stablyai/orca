import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { projectEventPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  writeDataFile
} from '../../persistence/persistence-test-harness'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import {
  readPluginProjectCatalog,
  watchPluginProjectCatalog
} from './plugin-project-catalog-events'

let stop = () => {}
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-events-'))
})
afterEach(async () => {
  stop()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

// A plugin may discard project-owned data on removal: host twins and subscription gaps
// must not turn into false deletions, and same-turn writes must retain their order.
it('keeps a host-qualified catalog through subscription gaps and synchronous Store mutations', () => {
  const store = createStore()
  const local = makeRepo({ id: 'shared', path: join(testState.dir, 'local') })
  const remote = makeRepo({ ...local, executionHostId: 'runtime:second' })
  store.addRepo(local)
  store.addRepo(remote)
  let listening = false
  let unavailable = false
  let reads = 0
  const listeners = new Set<() => void>()
  const received: string[][] = []
  const key = (project: { hostId: string | null; id: string }) =>
    JSON.stringify([project.hostId, project.id])
  const catalog = () => readPluginProjectCatalog(store)
  // Do not prewarm getRepos: its first read may happen only when a plugin subscribes.
  const model = new Map<string, ReturnType<typeof readPluginProjectCatalog>['projects'][number]>()
  const burst = makeRepo({ id: 'burst', path: join(testState.dir, 'burst') })
  stop = watchPluginProjectCatalog({
    read: () => {
      reads++
      if (unavailable) {
        throw new Error('catalog temporarily unavailable')
      }
      return catalog()
    },
    events: {
      wantsEvent: () => listening,
      emitEvent: (event, payload) => {
        const { project } = projectEventPayloadSchema.parse(payload)
        received.push([event, project.hostId!, project.id, project.name])
        if (event === 'project.removed') {
          model.delete(key(project))
        } else {
          model.set(key(project), project)
        }
        if (event === 'project.added' && project.id === burst.id) {
          store.updateRepo(burst, { displayName: 'Renamed before add returns' })
        }
      }
    },
    onStateWritten: (listener) => store.onStateWritten(listener),
    onListenersChanged: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  const setListening = (enabled: boolean) => {
    listening = enabled
    for (const listener of listeners) {
      listener()
    }
    if (enabled) {
      model.clear()
      for (const project of catalog().projects) {
        model.set(key(project), project)
      }
    }
  }
  store.updateRepo(local, { displayName: 'Before subscription' })
  expect(reads).toBe(0)
  setListening(true)
  expect(received).toEqual([])
  store.updateRepo(local, { displayName: 'Local renamed' })
  store.removeProjectForHost(remote)
  store.addRepo(burst)
  store.removeProjectForHost(burst)
  expect(received).toEqual([
    ['project.changed', 'local', 'shared', 'Local renamed'],
    ['project.removed', 'runtime:second', 'shared', 'test'],
    ['project.added', 'local', 'burst', 'test'],
    ['project.changed', 'local', 'burst', 'Renamed before add returns'],
    ['project.removed', 'local', 'burst', 'Renamed before add returns']
  ])
  expect([...model.values()]).toEqual(catalog().projects)

  setListening(false)
  store.updateRepo(local, { displayName: 'While unsubscribed' })
  setListening(true)
  expect(received).toHaveLength(5)
  unavailable = true
  store.updateRepo(local, { displayName: 'While unavailable' })
  expect(received).toHaveLength(5)
  unavailable = false
  store.updateRepo(local, { displayName: 'Listening again' })
  expect(received.at(-1)).toEqual(['project.changed', 'local', 'shared', 'Listening again'])
  expect([...model.values()]).toEqual(catalog().projects)
  stop()
  store.removeProjectForHost(local)
  expect(received).toHaveLength(6)
})

it('never reports removal of a project omitted by a truncated catalog', () => {
  const repos = Array.from({ length: 500 }, (_, index) =>
    makeRepo({ id: `project-${index}`, path: join(testState.dir, `project-${index}`) })
  )
  writeDataFile({ ...getDefaultPersistedState(testState.dir), repos })
  const store = createStore()
  const received: string[][] = []
  stop = watchPluginProjectCatalog({
    read: () => readPluginProjectCatalog(store),
    events: {
      wantsEvent: () => true,
      emitEvent: (event, payload) => {
        received.push([event, projectEventPayloadSchema.parse(payload).project.id])
      }
    },
    onStateWritten: (listener) => store.onStateWritten(listener),
    onListenersChanged: () => () => {}
  })
  const extra = makeRepo({ id: 'extra', path: join(testState.dir, 'extra') })
  store.addRepo(extra)
  store.reorderReposForHost([extra.id, ...repos.map((repo) => repo.id)], 'local')
  // project-499 still exists, but is now beyond project.list's 500-row projection.
  expect(store.getRepos().some((repo) => repo.id === 'project-499')).toBe(true)
  expect(received).toEqual([])
  store.removeProjectForHost(repos[0])
  expect(received).toEqual([
    ['project.removed', 'project-0'],
    ['project.added', 'extra']
  ])
})

it('keeps its complete baseline when a migration journal makes the display catalog hide a host', () => {
  const local = makeRepo({ id: 'local', path: join(testState.dir, 'local') })
  const remote = makeRepo({ id: 'hosted', path: '/project', connectionId: 'catalog-host' })
  writeDataFile({
    ...getDefaultPersistedState(testState.dir),
    repos: [local, remote],
    sshTargets: [
      {
        id: 'catalog-host',
        label: 'Fixture',
        host: 'unused.invalid',
        port: 22,
        username: 'fixture',
        orcadFence: { environmentId: 'destination' }
      }
    ]
  })
  const store = createStore()
  expect(readPluginProjectCatalog(store).projects.map((project) => project.id)).toEqual([
    'local',
    'hosted'
  ])
  const received: string[][] = []
  stop = watchPluginProjectCatalog({
    read: () => readPluginProjectCatalog(store),
    events: {
      wantsEvent: () => true,
      emitEvent: (event, payload) => {
        const { project } = projectEventPayloadSchema.parse(payload)
        received.push([event, project.id, project.name])
      }
    },
    onStateWritten: (listener) => store.onStateWritten(listener),
    onListenersChanged: () => () => {}
  })
  const directory = join(testState.dir, 'orcad-migration-cutovers')
  mkdirSync(directory)
  const journal = join(directory, 'unfinished.json')
  writeFileSync(journal, '{')
  // The existing display fallback stays unchanged, but events must not turn it into a deletion.
  expect(runtimeVisibleRepos(store).map((project) => project.id)).toEqual(['local'])
  store.updateRepo(local, { displayName: 'While journal unreadable' })
  expect(received).toEqual([])
  rmSync(journal)
  store.updateRepo(local, { displayName: 'After recovery' })
  expect(received).toEqual([['project.changed', 'local', 'After recovery']])
  expect(readPluginProjectCatalog(store).projects.map((project) => project.id)).toEqual([
    'local',
    'hosted'
  ])
})
