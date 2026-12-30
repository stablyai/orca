import { expect, it } from 'vitest'
import {
  adoptEndpointProjectCatalog,
  adoptEndpointRepo
} from '#shared/project/catalog/endpoint-catalog-adoption'
import { mergeFetchedHostProjectCatalog } from '#shared/project/catalog/project-compatibility-host-merge'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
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
