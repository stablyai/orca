import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readPersistedState,
  testState,
  writeDataFile
} from '../../persistence-test-harness'

const REPO = makeRepo({ id: 'r1', path: '/src/r1' })

function writeProfile(localTasksByProject: unknown, repo = REPO): void {
  writeDataFile({ ...getDefaultPersistedState(testState.dir), repos: [repo], localTasksByProject })
}

describe('LocalTaskPersistence', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-local-tasks-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('keeps rows and fields it cannot read when another task is saved', () => {
    const newerRow = { id: 7, title: 'Blocked', status: 'blocked', labels: ['x'] }
    writeProfile({
      'repo:r1': { tasks: [newerRow, 'garbage'], columns: ['blocked'] },
      'repo:other': 'unreadable'
    })
    const store = createStore()
    const { localTasks } = store.parts

    expect(localTasks.listLocalTasks('repo:r1')).toEqual([])
    expect(localTasks.createLocalTask('repo:r1', { title: 'New' }).id).toBe(8)
    store.flushOrThrow()

    expect(readPersistedState().localTasksByProject).toEqual({
      'repo:r1': {
        tasks: [newerRow, 'garbage', expect.objectContaining({ id: 8, title: 'New' })],
        columns: ['blocked'],
        nextLocalTaskId: 9
      },
      'repo:other': 'unreadable'
    })
  })

  it.each([
    ['the project', { 'repo:r1': { tasks: 'unreadable' } }],
    ['every project', 'unreadable']
  ])('refuses to write over unreadable tasks of %s', (_scope, saved) => {
    writeProfile(saved)
    const store = createStore()
    const { localTasks } = store.parts

    expect(() => localTasks.listLocalTasks('repo:r1')).toThrow()
    expect(() => localTasks.createLocalTask('repo:r1', { title: 'New' })).toThrow()
    store.flushOrThrow()

    expect(readPersistedState().localTasksByProject).toEqual(saved)
  })

  it('moves tasks with a project whose id changes when its remote is detected', () => {
    writeProfile(undefined)
    const store = createStore()
    store.parts.localTasks.createLocalTask('repo:r1', { title: 'Keep me' })

    store.parts.repos.updateRepo(REPO, {
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.com/ws/repo',
        remoteName: 'origin',
        remoteUrl: 'git@gitlab.com:ws/repo.git'
      }
    })

    expect(store.parts.localTasks.listLocalTasks('repo:r1')).toEqual([])
    expect(store.parts.localTasks.listLocalTasks('git:gitlab.com/ws/repo')).toMatchObject([
      { id: 1, title: 'Keep me' }
    ])
  })

  it('never gives a deleted task’s id to a new task', () => {
    writeProfile(undefined)
    const { localTasks } = createStore().parts
    localTasks.createLocalTask('repo:r1', { title: 'First' })
    localTasks.deleteLocalTask('repo:r1', 1)

    expect(localTasks.createLocalTask('repo:r1', { title: 'Second' }).id).toBe(2)
  })
})
