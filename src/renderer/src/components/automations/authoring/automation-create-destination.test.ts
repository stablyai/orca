import { expect, it } from 'vitest'
import { adoptEndpointRepo } from '../../../../../shared/project/catalog/endpoint-catalog-adoption'
import { projectHostSetupProjectionFromRepos } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import { groupReposByAutomationAuthority } from '../hosts/automation-authority-identity'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import {
  automationCreateEligibleProjects,
  resolveAutomationCreateDestination
} from './automation-create-destination'
import { buildAutomationRunContextForRepo } from './automation-run-context'

it('can build the selected host’s run context when another host lists the same repo id', () => {
  const repo = { id: 'shared', path: '/desktop', displayName: 'Docs', badgeColor: '', addedAt: 1 }
  const repos = [
    adoptEndpointRepo({ kind: 'local' }, repo),
    adoptEndpointRepo({ kind: 'environment', environmentId: 'team' }, { ...repo, path: '/server' })
  ]
  const tables = groupReposByAutomationAuthority(repos)
  const { setups } = projectHostSetupProjectionFromRepos(repos)
  const ssh = {
    targetsHydrated: true,
    targets: [],
    removedTargetLabels: new Map(),
    connectionStatusByTargetId: new Map()
  }
  const { entries } = buildAutomationHostCatalog({
    desktop: { label: 'Desktop', ssh },
    runtimeCatalogSettled: true,
    runtimes: [
      {
        environmentId: 'team',
        label: 'Team',
        pairingRevision: 1,
        authorityHealth: 'fresh',
        querySupport: 'scoped',
        ssh
      }
    ]
  })

  const runFor = (key: string) => {
    const target = resolveAutomationCreateDestination(
      entries.find((entry) => entry.stableKey === key)
    )
    if (target.status !== 'ready') {
      throw new Error('Expected a connected host')
    }
    return buildAutomationRunContextForRepo({
      repoId: 'shared',
      repos: automationCreateEligibleProjects(tables, target, repos),
      projectHostSetups: setups
    })
  }

  expect(runFor('host:runtime:team:self')).toMatchObject({
    hostId: 'runtime:team',
    path: '/server'
  })
  expect(runFor('host:desktop:self')).toMatchObject({ hostId: 'local', path: '/desktop' })
})
