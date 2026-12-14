// Removing a paired machine retires the WSL hosts it relayed: their projects leave the sidebar with
// it, and a catalog read still out for one of them can't bring its section back.
import { afterEach, expect, it } from 'vitest'
import {
  connectedRuntimeStatus,
  publicRuntimeEnvironment
} from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { makeProjectGroup } from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { makeFolderWorkspace } from '../../folder-workspaces/folder-workspace.test-fixture'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedHostsOfRetiredMachines } from './relayed-hosts-of-retired-machines'
import { hostFilterWithoutRetiredHosts } from './retired-visible-workspace-hosts'
import {
  claimHostCatalogFence,
  isHostCatalogIdentityCurrent
} from '../../host-catalog/host-catalog-fence'
import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'

const REMOVED_HOST = 'relayed-wsl:desk-pc:Ubuntu'
const KEPT_HOST = 'relayed-wsl:laptop:Debian'

function repo(id: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#fff',
    worktreeBasePath: '/work',
    addedAt: 1_700_000_000_000,
    executionHostId
  }
}

it('drops the projects of the WSL hosts a removed paired machine relayed, and only those', () => {
  const store = createTestStore()
  const machines = [
    publicRuntimeEnvironment({ id: 'desk-pc' }),
    publicRuntimeEnvironment({ id: 'laptop' })
  ]
  store.getState().setRuntimeEnvironments(machines)
  seedStore(store, {
    repos: [
      repo('on-removed', toRuntimeExecutionHostId(REMOVED_HOST)),
      repo('on-kept', toRuntimeExecutionHostId(KEPT_HOST)),
      repo('local', 'local')
    ],
    // The board columns each host sent, keyed by the host itself.
    hostWorkspaceStatuses: { [REMOVED_HOST]: [], [KEPT_HOST]: [] }
  })

  const readOut = (environmentId: string) =>
    claimHostCatalogFence(store.getState, 'repos', { kind: 'environment', environmentId })
  const removedRead = readOut(REMOVED_HOST)
  const keptRead = readOut(KEPT_HOST)

  store.getState().setRuntimeEnvironments(machines.filter((machine) => machine.id === 'laptop'))

  expect(store.getState().repos.map((kept) => kept.id)).toEqual(['on-kept', 'local'])
  expect(Object.keys(store.getState().hostWorkspaceStatuses)).toEqual([KEPT_HOST])
  // A catalog read still out for the removed machine's host is refused; the other machine's isn't.
  expect(isHostCatalogIdentityCurrent(store.getState(), removedRead)).toBe(false)
  expect(isHostCatalogIdentityCurrent(store.getState(), keptRead)).toBe(true)

  // Paired again, its hosts' catalogs load again.
  store.getState().setRuntimeEnvironments(machines)
  expect(isHostCatalogIdentityCurrent(store.getState(), readOut(REMOVED_HOST))).toBe(true)
})

it('takes a removed machine and its WSL hosts out of the sidebar host filter', () => {
  const store = createTestStore()
  const machines = [
    publicRuntimeEnvironment({ id: 'desk-pc' }),
    publicRuntimeEnvironment({ id: 'laptop' })
  ]
  store.getState().setRuntimeEnvironments(machines)
  store
    .getState()
    .setVisibleWorkspaceHostIds([
      'runtime:desk-pc',
      toRuntimeExecutionHostId(REMOVED_HOST),
      toRuntimeExecutionHostId(KEPT_HOST),
      'local'
    ])

  store.getState().setRuntimeEnvironments(machines.filter((machine) => machine.id === 'laptop'))

  expect(store.getState().visibleWorkspaceHostIds).toEqual([
    toRuntimeExecutionHostId(KEPT_HOST),
    'local'
  ])
})

it('falls back to All hosts when the filter held only the removed machine’s hosts', () => {
  const store = createTestStore()
  const machines = [publicRuntimeEnvironment({ id: 'desk-pc' })]
  store.getState().setRuntimeEnvironments(machines)
  store.getState().setWorkspaceHostScope(toRuntimeExecutionHostId(REMOVED_HOST))
  expect(store.getState().visibleWorkspaceHostIds).toEqual([toRuntimeExecutionHostId(REMOVED_HOST)])

  store.getState().setRuntimeEnvironments([])

  // Not an empty view: a machine paired again under a new id shows its hosts.
  expect(store.getState().visibleWorkspaceHostIds).toBeNull()
  expect(store.getState().workspaceHostScope).toBe('all')
})

afterEach(() => {
  setRelayedWslHosts([])
})

const REMOVED_HOST_ID = toRuntimeExecutionHostId(REMOVED_HOST)
const known = () => ({ runtimeStatusByEnvironmentId: new Map() })

// Each place this window may still know a removed machine's relayed host from, alone.
it.each([
  {
    source: 'its machine’s listing',
    state: () => {
      setRelayedWslHosts([
        {
          environmentId: REMOVED_HOST,
          pairedEnvironmentId: 'desk-pc',
          pairedName: 'Desk PC',
          label: 'Ubuntu',
          distro: 'Ubuntu',
          relay: 'ready'
        }
      ])
      return known()
    }
  },
  {
    source: 'a status',
    state: () => ({
      runtimeStatusByEnvironmentId: new Map([[REMOVED_HOST, connectedRuntimeStatus('wsl', 1)]])
    })
  },
  {
    source: 'a project group',
    state: () => ({
      ...known(),
      projectGroups: [{ ...makeProjectGroup(), executionHostId: REMOVED_HOST_ID }]
    })
  },
  {
    source: 'a folder',
    state: () => ({
      ...known(),
      folderWorkspaces: [makeFolderWorkspace({ executionHostId: REMOVED_HOST_ID })]
    })
  }
])('retires a relayed host known only from $source', ({ state }) => {
  expect(relayedHostsOfRetiredMachines(state(), ['desk-pc'])).toEqual([REMOVED_HOST])
  expect(relayedHostsOfRetiredMachines(state(), ['laptop'])).toEqual([])
})

it('retires the old relayed hosts when a machine is re-paired to a different peer under its id', () => {
  const store = createTestStore()
  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'desk-pc', pairingRevision: 1 })])
  seedStore(store, {
    repos: [repo('on-old-peer', REMOVED_HOST_ID), repo('local', 'local')],
    hostWorkspaceStatuses: { [REMOVED_HOST]: [] }
  })

  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'desk-pc', pairingRevision: 2 })])

  expect(store.getState().repos.map((kept) => kept.id)).toEqual(['local'])
  expect(store.getState().hostWorkspaceStatuses).toEqual({})
  // Still paired, so its hosts load again once the new peer's list names them.
  const read = claimHostCatalogFence(store.getState, 'repos', {
    kind: 'environment',
    environmentId: REMOVED_HOST
  })
  expect(isHostCatalogIdentityCurrent(store.getState(), read)).toBe(true)
})

it('keeps the host filter entry of a host re-paired under its id, which is still listed', () => {
  const store = createTestStore()
  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'wsl-ubuntu', pairingRevision: 1 })])
  store.getState().setVisibleWorkspaceHostIds(['runtime:wsl-ubuntu', 'local'])

  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'wsl-ubuntu', pairingRevision: 2 })])

  expect(store.getState().visibleWorkspaceHostIds).toEqual(['runtime:wsl-ubuntu', 'local'])
})

it('moves a scope left on a removed host to All hosts, keeping the hosts still listed', () => {
  expect(
    hostFilterWithoutRetiredHosts(
      {
        visibleWorkspaceHostIds: ['local', toRuntimeExecutionHostId(KEPT_HOST)],
        workspaceHostScope: REMOVED_HOST_ID
      },
      new Set(['desk-pc'])
    )
  ).toEqual({
    visibleWorkspaceHostIds: ['local', toRuntimeExecutionHostId(KEPT_HOST)],
    workspaceHostScope: 'all'
  })
})

it('leaves the host filter alone when it names no removed host, or the store holds none', () => {
  const removed = new Set(['desk-pc'])
  expect(
    hostFilterWithoutRetiredHosts(
      {
        visibleWorkspaceHostIds: ['local', toRuntimeExecutionHostId(KEPT_HOST)],
        workspaceHostScope: 'all'
      },
      removed
    )
  ).toBeNull()
  // A store built without the UI slice has no filter to write.
  expect(
    hostFilterWithoutRetiredHosts({ visibleWorkspaceHostIds: [REMOVED_HOST_ID] }, removed)
  ).toBeNull()
})
