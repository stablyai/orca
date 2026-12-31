import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { archiveProjectEnv, type ArchiveProjectStore } from './archive-project-env'
import { makeHookTestRepo } from './hooks-test-fixtures'
import { runHook } from './hooks'

it('restricts project values to the current local archive command on the registered host', async () => {
  const repo = makeHookTestRepo({ scripts: { archive: 'cleanup' } })
  let hostId: 'local' | 'ssh:other' = 'local'
  const store: ArchiveProjectStore = {
    getRepo: () => repo,
    getProjects: () => [
      {
        id: 'project',
        displayName: 'test',
        badgeColor: '#000',
        sourceRepoIds: [repo.id],
        members: [],
        createdAt: 1,
        updatedAt: 1,
        config: { envVars: { APP_ENV: 'private' } }
      }
    ],
    getProjectHostSetups: () => [
      {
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
    ]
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

it('keeps host Infisical tokens out of a local setup hook for an Infisical project', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-hook-infisical-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  vi.stubEnv('INFISICAL_TOKEN', 'synthetic-hook-token')
  vi.stubEnv('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN', 'synthetic-hook-token')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const repo = makeHookTestRepo()
  const store: ArchiveProjectStore = {
    getRepo: () => repo,
    getProjects: () => [
      {
        id: 'project',
        displayName: 'test',
        badgeColor: '#000',
        sourceRepoIds: [repo.id],
        members: [],
        createdAt: 1,
        updatedAt: 1,
        config: {
          secretConnectors: {
            infisical: {
              enabled: true,
              infisicalProjectId: 'fixture',
              environment: 'dev',
              path: '/'
            }
          }
        }
      }
    ],
    getProjectHostSetups: () => [
      {
        id: 'setup',
        projectId: 'project',
        repoId: repo.id,
        displayName: 'test',
        hostId: 'local',
        path: repo.path,
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 1,
        updatedAt: 1
      }
    ]
  }
  const result = await runHook('setup', cwd, repo, cwd, undefined, {
    hooks: {
      scripts: {
        setup:
          'node -e "process.exit(process.env.INFISICAL_TOKEN || process.env.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN ? 1 : 0)"'
      }
    },
    projectStore: store
  })
  expect(result.success).toBe(true)
})
