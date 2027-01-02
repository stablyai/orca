import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { Repo } from '#shared/repository/repo-types'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import {
  countSettingsCheckoutMachines,
  formatSettingsCheckoutMachineList,
  groupSettingsCheckoutsByHost
} from './settings-checkout-list'

const upstream = { owner: 'example', repo: 'orca' }
const local: Repo = {
  id: 'orca',
  path: '/code/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 0,
  upstream
}
const clone = { ...local, id: 'orca-2', path: 'C:/Code/orca-2' }
const ssh = { ...local, id: 'remote', path: '/home/dev/orca', connectionId: 'devbox' }
const server: Repo = {
  ...local,
  id: 'server',
  path: '/srv/orca',
  executionHostId: 'runtime:server'
}

describe('settings checkout machine counts', () => {
  it('folds SSH and servers into one remote count and lists each machine', () => {
    const remotes = ['vm-c', 'vm-a', 'vm-b', 'vm-d', 'vm-e', 'vm-f'].map((name, index) => ({
      ...server,
      id: `server-${index}`,
      path: `/srv/orca-${index}`,
      executionHostId: `runtime:${name}` as const
    }))
    const repos = [
      local,
      clone,
      ssh,
      server,
      { ...server, id: 'server-2', path: '/srv/orca-2' },
      ...remotes
    ]
    const groups = groupSettingsCheckoutsByHost(projectHostSetupProjectionFromRepos(repos).setups)
    const labels = groups.map((group) =>
      group[0].hostId === 'local' ? 'This computer' : group[0].hostId.split(':')[1]
    )

    const counts = countSettingsCheckoutMachines(groups, labels)

    expect(counts.map(({ kind, count }) => [kind, count])).toEqual([
      ['local', 2],
      ['remote', 9]
    ])
    expect(formatSettingsCheckoutMachineList(counts[0], translate)).toBe('This computer (2)')
    expect(formatSettingsCheckoutMachineList(counts[1], translate)).toBe(
      '9 checkouts: devbox, server (2), vm-a, vm-b, vm-c, +3 more'
    )
  })

  it('sorts numbered machine labels in numeric order', () => {
    const build10 = {
      ...server,
      id: 'build-10',
      path: '/srv/build-10',
      executionHostId: 'runtime:build-10' as const
    }
    const build2 = {
      ...server,
      id: 'build-2',
      path: '/srv/build-2',
      executionHostId: 'runtime:build-2' as const
    }
    const groups = groupSettingsCheckoutsByHost(
      projectHostSetupProjectionFromRepos([local, build10, build2]).setups
    )
    const labels = groups.map((group) =>
      group[0].hostId === 'local'
        ? 'This computer'
        : group[0].hostId === 'runtime:build-10'
          ? 'Build 10'
          : 'Build 2'
    )

    const counts = countSettingsCheckoutMachines(groups, labels)

    expect(counts.map(({ kind, count }) => [kind, count])).toEqual([
      ['local', 1],
      ['remote', 2]
    ])
    expect(counts[1].machines).toEqual([
      { label: 'Build 2', count: 1 },
      { label: 'Build 10', count: 1 }
    ])
  })
})
