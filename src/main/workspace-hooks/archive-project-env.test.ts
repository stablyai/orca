import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { expect, it } from 'vitest'
import { makeHookTestRepo } from './hooks-test-fixtures'
import { archiveProjectEnv } from './archive-project-env'

it('keeps archive values across an unrelated repo update but refuses changed project values', async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'archive-owner-'))
  try {
    const store = createStore()
    const repo = makeHookTestRepo({
      mode: 'auto',
      commandSourcePolicy: 'local-only',
      scripts: { setup: '', archive: 'cleanup' }
    })
    store.addRepo({ ...repo })
    store.addRepo(makeRepo({ id: 'other', path: '/other' }))
    const project = store.parts.projects.getProjectOwner(repo.id)!.project
    // Without values the grant ignores timestamps, so only the path checks can refuse a move.
    const withoutValues = await archiveProjectEnv(store, repo, 'cleanup', testState.dir)
    expect(withoutValues?.env).toEqual({})
    store.parts.projects.updateProject(project.id, { config: { envVars: { APP_ENV: 'first' } } })
    const prepared = await archiveProjectEnv(store, repo, 'cleanup', testState.dir)
    expect(prepared?.env).toEqual({ APP_ENV: 'first' })
    expect(await archiveProjectEnv(store, repo, 'shared\ncleanup', testState.dir)).toBeUndefined()
    store.updateRepo(store.getRepo('other')!, { displayName: 'renamed' })
    expect(prepared?.isCurrent()).toBe(true)
    store.reorderRepos(['other', repo.id])
    expect(prepared?.isCurrent()).toBe(true)
    store.parts.projects.updateProject(project.id, { config: { envVars: { APP_ENV: 'second' } } })
    expect(prepared?.isCurrent()).toBe(false)
    const next = await archiveProjectEnv(store, repo, 'cleanup', testState.dir)
    expect(next?.env).toEqual({ APP_ENV: 'second' })
    const remote = store.updateRepo(repo, { executionHostId: 'ssh:other' })!
    expect(next?.isCurrent()).toBe(false)
    expect(await archiveProjectEnv(store, remote, 'cleanup', testState.dir)).toBeUndefined()
    store.updateRepo(remote, { executionHostId: 'local' })
    expect(next?.isCurrent()).toBe(true)
    store.updateRepo(store.getRepo(repo.id)!, {
      hookSettings: {
        mode: 'auto',
        scripts: { setup: '', archive: 'cleanup' },
        commandSourcePolicy: 'shared-only'
      }
    })
    expect(next?.isCurrent()).toBe(false)
    expect(
      await archiveProjectEnv(store, store.getRepo(repo.id)!, 'cleanup', testState.dir)
    ).toBeUndefined()
    store.updateRepo(repo, { hookSettings: repo.hookSettings })
    expect(next?.isCurrent()).toBe(true)
    const { setup } = store.parts.projects.getProjectOwner(repo.id)!
    store.deleteProjectHostSetup({ setupId: setup.id })
    expect(next?.isCurrent()).toBe(false)
    store.addRepo({ ...repo })
    expect(withoutValues?.isCurrent()).toBe(true)
    store.deleteProjectHostSetup({ setupId: setup.id })
    store.addRepo({ ...repo, path: '/moved' })
    expect(withoutValues?.isCurrent()).toBe(false)
  } finally {
    await closeTestStores()
    await rm(testState.dir, { recursive: true, force: true })
  }
})
