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
import { copyLocalTasksToProject } from '../../tracking-repos/local-task-project-changes'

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

  it('keeps tasks on their host when another host has the same repo id', () => {
    const remote = (canonicalKey: string) => ({
      canonicalKey,
      remoteName: 'origin',
      remoteUrl: `git@${canonicalKey}`
    })
    const onSsh = makeRepo({
      id: 'r1',
      path: '/src/r1',
      executionHostId: 'ssh:box',
      gitRemoteIdentity: remote('gitlab.com/ws/b')
    })
    writeDataFile({ ...getDefaultPersistedState(testState.dir), repos: [onSsh, REPO] })
    const { localTasks, repos } = createStore().parts
    localTasks.createLocalTask('repo:r1', { title: 'Local only' })

    repos.updateRepo(REPO, { gitRemoteIdentity: remote('gitlab.com/ws/a') })

    expect(localTasks.listLocalTasks('git:gitlab.com/ws/a')).toMatchObject([
      { title: 'Local only' }
    ])
    expect(localTasks.listLocalTasks('git:gitlab.com/ws/b')).toEqual([])
  })

  it('never gives a deleted task’s id to a new task', () => {
    writeProfile(undefined)
    const { localTasks } = createStore().parts
    localTasks.createLocalTask('repo:r1', { title: 'First' })
    localTasks.deleteLocalTask('repo:r1', 1)

    expect(localTasks.createLocalTask('repo:r1', { title: 'Second' }).id).toBe(2)
  })

  it('drops a removed project’s tasks instead of moving them to the same repo on another host', () => {
    const onHost = (key: string, hostId: 'local' | 'ssh:box') =>
      makeRepo({
        id: 'r1',
        path: '/src/r1',
        executionHostId: hostId,
        gitRemoteIdentity: { canonicalKey: key, remoteName: 'origin', remoteUrl: `git@${key}` }
      })
    const local = onHost('gitlab.com/ws/a', 'local')
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [local, onHost('gitlab.com/ws/b', 'ssh:box')]
    })
    const { localTasks, repos } = createStore().parts
    localTasks.createLocalTask('git:gitlab.com/ws/a', { title: 'Gone' })
    localTasks.createLocalTask('git:gitlab.com/ws/b', { title: 'Stays' })

    repos.removeProjectForHost(local)

    expect(localTasks.listLocalTasks('git:gitlab.com/ws/b')).toMatchObject([{ title: 'Stays' }])
    expect(localTasks.listLocalTasks('git:gitlab.com/ws/a')).toEqual([])
  })

  it.each([
    ['the source profile', { b: { tasks: [] } }, null],
    ['the target profile', null, { a: { tasks: [] } }],
    ['the target project', { b: { tasks: 'unreadable' } }, { a: { tasks: [] } }],
    ['the moved project', { b: { tasks: [] } }, { a: { tasks: 'unreadable' } }]
  ])(
    'refuses a profile move it cannot complete: unreadable tasks of %s',
    (_scope, saved, source) => {
      expect(() =>
        copyLocalTasksToProject(saved, { saved: source, fromProjectId: 'a', toProjectId: 'b' })
      ).toThrow()
    }
  )

  it('moves unreadable tasks as saved, and never onto an id the target already used', () => {
    const move = (saved: unknown, bucket: unknown) =>
      copyLocalTasksToProject(saved, { saved: { a: bucket }, fromProjectId: 'a', toProjectId: 'b' })

    expect(move({}, { tasks: 'unreadable' })).toEqual({ b: { tasks: 'unreadable' } })
    expect(move({ b: { tasks: [], nextLocalTaskId: 5 } }, { tasks: [{ id: 2 }] })).toEqual({
      b: { tasks: [{ id: 5 }], nextLocalTaskId: 6 }
    })
    expect(() =>
      move({ b: { tasks: [], nextLocalTaskId: 2 ** 53 } }, { tasks: [{ id: 1 }] })
    ).toThrow()
  })
})
