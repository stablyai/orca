import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import {
  getProjectCheckoutKey,
  type ProjectGroupingSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import {
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { buildProjectHostSetupOptions } from './project-host-setup-options'

const PROJECT_ID = 'project:acme/app'
const RUNTIME_CAPS = [
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY
]

function makeHost(
  id: ExecutionHostId,
  kind: ExecutionHostRegistryEntry['kind'],
  label: string,
  extra?: Partial<ExecutionHostRegistryEntry>
): ExecutionHostRegistryEntry {
  return {
    id,
    kind,
    label,
    detail: label,
    health: kind === 'local' ? 'local' : 'available',
    ...(kind === 'runtime' ? { capabilities: RUNTIME_CAPS } : {}),
    ...extra
  }
}

function makeRepo(id: string, path: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    executionHostId
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> & Pick<ProjectHostSetup, 'id' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    projectId: PROJECT_ID,
    displayName: overrides.id,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('buildProjectHostSetupOptions', () => {
  it('scopes Run on rows to the selected checkout group, preserves distinct surfaces/paths, and collapses merged direct routes', () => {
    const hosts: ExecutionHostRegistryEntry[] = [
      makeHost('local', 'local', 'Local'),
      makeHost('runtime:mac', 'runtime', 'Mac'),
      makeHost('runtime:hub', 'runtime', 'Hub'),
      makeHost('ssh:foo', 'ssh', 'Foo'),
      makeHost('runtime:box-x', 'runtime', 'Box X', { aliasHostIds: ['ssh:box-x'] }),
      makeHost('ssh:box-x', 'ssh', 'Box X SSH', { mergedIntoHostId: 'runtime:box-x' }),
      makeHost('runtime:empty', 'runtime', 'Empty')
    ]

    const localA = makeSetup({ id: 'setup-a', hostId: 'local', repoId: 'repo-a', path: '/repos/a' })
    const localB = makeSetup({ id: 'setup-b', hostId: 'local', repoId: 'repo-b', path: '/repos/b' })
    const localC = makeSetup({ id: 'setup-c', hostId: 'local', repoId: 'repo-c', path: '/repos/c' })
    const localPosixUpper = makeSetup({
      id: 'setup-posix-upper',
      hostId: 'local',
      repoId: 'repo-posix-upper',
      path: '/home/Me/repo'
    })
    const localPosixLower = makeSetup({
      id: 'setup-posix-lower',
      hostId: 'local',
      repoId: 'repo-posix-lower',
      path: '/home/me/repo'
    })
    const localWslUbuntu = makeSetup({
      id: 'setup-wsl-ubuntu',
      hostId: 'local',
      repoId: 'repo-wsl-ubuntu',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
    })
    const localWslDebian = makeSetup({
      id: 'setup-wsl-debian',
      hostId: 'local',
      repoId: 'repo-wsl-debian',
      path: '\\\\wsl.localhost\\Debian\\home\\me\\repo'
    })
    // Reuses local A's setup id and repo id on another host.
    const macTwin = makeSetup({
      id: 'setup-a',
      hostId: 'runtime:mac',
      executionHostId: 'runtime:mac',
      connectionId: null,
      repoId: 'repo-a',
      path: '/repos/a'
    })
    const nestedFoo = makeSetup({
      id: 'setup-nested-foo',
      hostId: 'runtime:hub',
      executionHostId: 'ssh:foo',
      connectionId: null,
      repoId: 'repo-nested-foo',
      path: '/home/me/repo'
    })
    const directFoo = makeSetup({
      id: 'setup-direct-foo',
      hostId: 'ssh:foo',
      repoId: 'repo-direct-foo',
      path: '/home/me/repo'
    })
    const boxXRuntime = makeSetup({
      id: 'setup-box-x-runtime',
      hostId: 'runtime:box-x',
      executionHostId: 'runtime:box-x',
      connectionId: null,
      repoId: 'repo-box-x-runtime',
      path: 'c:/repo'
    })
    const boxXSsh = makeSetup({
      id: 'setup-box-x-ssh',
      hostId: 'ssh:box-x',
      repoId: 'repo-box-x-ssh',
      path: 'C:\\Repo'
    })

    const setups = [
      localA,
      localB,
      localC,
      localPosixUpper,
      localPosixLower,
      localWslUbuntu,
      localWslDebian,
      macTwin,
      nestedFoo,
      directFoo,
      boxXRuntime,
      boxXSsh
    ]
    const eligibleRepos = setups.map((setup) => makeRepo(setup.repoId, setup.path, setup.hostId))
    const groupingSettings: ProjectGroupingSettings = {
      mode: 'repository',
      overrides: { [getProjectCheckoutKey(localA)]: 'separate' }
    }

    const fromSeparateA = buildProjectHostSetupOptions({
      projectId: PROJECT_ID,
      projectHostSetups: setups,
      eligibleRepos,
      hosts,
      selectedSetup: { projectHostSetupId: 'setup-a', hostId: 'local' },
      groupingSettings
    })
    expect(fromSeparateA.map((row) => [row.kind, row.id, row.hostId])).toEqual([
      ['ready', 'setup-a', 'local']
    ])

    const fromCombinedB = buildProjectHostSetupOptions({
      projectId: PROJECT_ID,
      projectHostSetups: setups,
      eligibleRepos,
      hosts,
      selectedSetup: { projectHostSetupId: 'setup-b', hostId: 'local' },
      groupingSettings
    })
    expect(fromCombinedB.map((row) => [row.kind, row.id, row.hostId])).toEqual([
      ['ready', 'setup-posix-lower', 'local'],
      ['ready', 'setup-posix-upper', 'local'],
      ['ready', 'setup-b', 'local'],
      ['ready', 'setup-c', 'local'],
      ['ready', 'setup-wsl-debian', 'local'],
      ['ready', 'setup-wsl-ubuntu', 'local'],
      ['ready', 'setup-box-x-runtime', 'runtime:box-x'],
      ['needs-setup', 'needs-setup:runtime:empty', 'runtime:empty'],
      ['ready', 'setup-direct-foo', 'ssh:foo'],
      ['ready', 'setup-nested-foo', 'runtime:hub'],
      ['ready', 'setup-a', 'runtime:mac']
    ])
    const boxXRow = fromCombinedB.find(
      (row) => row.kind === 'ready' && row.id === 'setup-box-x-runtime'
    )
    expect(boxXRow && boxXRow.kind === 'ready' ? boxXRow.aliasSetups : undefined).toEqual([
      { id: 'setup-box-x-ssh', hostId: 'ssh:box-x' }
    ])

    const withoutSettings = buildProjectHostSetupOptions({
      projectId: PROJECT_ID,
      projectHostSetups: setups,
      eligibleRepos,
      hosts,
      selectedSetup: { projectHostSetupId: 'setup-b', hostId: 'local' }
    })
    expect(withoutSettings.map((row) => [row.kind, row.id, row.hostId])).toEqual([
      ['ready', 'setup-b', 'local'],
      ['ready', 'setup-box-x-runtime', 'runtime:box-x'],
      ['needs-setup', 'needs-setup:runtime:empty', 'runtime:empty'],
      ['ready', 'setup-direct-foo', 'ssh:foo'],
      ['ready', 'setup-nested-foo', 'runtime:hub'],
      ['ready', 'setup-a', 'runtime:mac']
    ])
  })
})
