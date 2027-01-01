import { expect, it } from 'vitest'
import {
  adoptEndpointProjectCatalog,
  adoptEndpointRepo
} from '#shared/project/catalog/endpoint-catalog-adoption'
import { mergeFetchedHostProjectCatalog } from '#shared/project/catalog/project-compatibility-host-merge'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import { upsertProjectFromHostReply } from '#shared/project/catalog/project-host-reply-merge'
import type { Repo } from '#shared/repository/repo-types'
import { getLocalRepoProjectExecutionRuntimeContext } from './local-preflight-context'

it('does not route local agent launches to a paired server’s WSL distro after its project catalog refresh', () => {
  const localRepo: Repo = {
    id: 'local-checkout',
    path: 'C:\\src\\app',
    displayName: 'app',
    badgeColor: '#fff',
    addedAt: 1,
    executionHostId: 'local',
    upstream: { owner: 'example', repo: 'app' }
  }
  const serverRepo: Repo = { ...localRepo, id: 'server-checkout', path: 'D:\\src\\app' }
  const local = projectHostSetupProjectionFromRepos([localRepo])
  const server = projectHostSetupProjectionFromRepos([serverRepo])
  const target = { kind: 'environment', environmentId: 'paired-windows' } as const
  const fetched = adoptEndpointProjectCatalog(
    target,
    [{ ...server.projects[0]!, localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' } }],
    server.setups
  )
  const repos = [localRepo, adoptEndpointRepo(target, serverRepo)]
  const after = mergeFetchedHostProjectCatalog({
    previous: { projects: local.projects, projectHostSetups: local.setups },
    fetched,
    repos,
    hostId: 'runtime:paired-windows'
  })

  // No desktop override means local launches must keep inheriting the desktop default.
  const runtime = getLocalRepoProjectExecutionRuntimeContext(
    { projects: after.projects, repos, settings: null },
    localRepo.id,
    'win32',
    { wslAvailable: true, availableWslDistros: ['Ubuntu'] }
  )
  expect(runtime).toMatchObject({
    status: 'resolved',
    runtime: { kind: 'windows-host', reason: 'global-default' }
  })
})

it('keeps the local WSL runtime when an SSH twin shares the repo id', () => {
  const localRepo: Repo = {
    id: 'repo1',
    path: 'C:\\src\\app',
    displayName: 'app',
    badgeColor: '#fff',
    addedAt: 1,
    executionHostId: 'local',
    upstream: { owner: 'example', repo: 'app' }
  }
  const sshRepo: Repo = {
    ...localRepo,
    path: '/srv/app',
    connectionId: 'conn1',
    executionHostId: 'ssh:conn1'
  }
  const project = {
    ...projectHostSetupProjectionFromRepos([localRepo]).projects[0]!,
    localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' } as const
  }
  const wslContext = { wslAvailable: true, availableWslDistros: ['Ubuntu'] }

  for (const repos of [
    [localRepo, sshRepo],
    [sshRepo, localRepo]
  ]) {
    const runtime = getLocalRepoProjectExecutionRuntimeContext(
      { projects: [project], repos, settings: null },
      localRepo.id,
      'win32',
      wslContext
    )
    expect(runtime).toMatchObject({
      status: 'resolved',
      runtime: { kind: 'wsl', distro: 'Ubuntu' }
    })
  }

  expect(
    getLocalRepoProjectExecutionRuntimeContext(
      { projects: [project], repos: [sshRepo], settings: null },
      localRepo.id,
      'win32',
      wslContext
    )
  ).toBeUndefined()
})

it.each([undefined, { kind: 'windows-host' }] as const)(
  'keeps the local runtime choice %o when a paired server answers a project setup',
  (localChoice) => {
    const localRepo: Repo = {
      id: 'local-checkout',
      path: 'C:\\src\\app',
      displayName: 'app',
      badgeColor: '#fff',
      addedAt: 1,
      executionHostId: 'local',
      upstream: { owner: 'example', repo: 'app' }
    }
    const target = { kind: 'environment', environmentId: 'paired-windows' } as const
    const serverRepo = adoptEndpointRepo(target, { ...localRepo, id: 'server-checkout' })
    const project = projectHostSetupProjectionFromRepos([localRepo]).projects[0]!
    const [after] = upsertProjectFromHostReply(
      [{ ...project, ...(localChoice ? { localWindowsRuntimePreference: localChoice } : {}) }],
      {
        ...project,
        sourceRepoIds: [serverRepo.id],
        localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' }
      },
      [localRepo, serverRepo],
      target
    )

    expect(after?.sourceRepoIds).toEqual(['local-checkout', 'server-checkout'])
    expect(after?.localWindowsRuntimePreference).toEqual(localChoice)
  }
)
