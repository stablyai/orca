import { expect, it } from 'vitest'
import { archiveProjectEnv, type ArchiveProjectStore } from './archive-project-env'
import { makeHookTestRepo } from './hooks-test-fixtures'

it('restricts project values to the current local archive command on the registered host', async () => {
  const repo = makeHookTestRepo({ scripts: { archive: 'cleanup' } })
  let hostId: 'local' | 'ssh:other' = 'local'
  const store: ArchiveProjectStore = {
    getRepo: () => repo,
    parts: {
      projects: {
        getProjectOwner: () => ({
          isCurrent: () => hostId === 'local',
          project: {
            id: 'project',
            displayName: 'test',
            badgeColor: '#000',
            sourceRepoIds: [repo.id],
            members: [],
            createdAt: 1,
            updatedAt: 1,
            config: { envVars: { APP_ENV: 'private' } }
          },
          setup: {
            id: 'setup',
            projectId: 'project',
            repoId: repo.id,
            displayName: 'test',
            hostId,
            path: repo.path,
            setupState: 'ready',
            setupMethod: 'legacy-repo',
            createdAt: 1,
            updatedAt: 1
          }
        })
      }
    }
  }
  const prepared = await archiveProjectEnv(store, repo, 'cleanup', process.cwd())
  expect(prepared?.env).toEqual({ APP_ENV: 'private' })
  expect(await archiveProjectEnv(store, repo, 'shared\ncleanup', process.cwd())).toBeUndefined()
  hostId = 'ssh:other'
  expect(prepared?.isCurrent()).toBe(false)
  expect(await archiveProjectEnv(store, repo, 'cleanup', process.cwd())).toBeUndefined()
  hostId = 'local'
  repo.hookSettings = {
    mode: 'auto',
    scripts: { setup: '', archive: 'cleanup' },
    commandSourcePolicy: 'shared-only'
  }
  expect(await archiveProjectEnv(store, repo, 'cleanup', process.cwd())).toBeUndefined()
})
