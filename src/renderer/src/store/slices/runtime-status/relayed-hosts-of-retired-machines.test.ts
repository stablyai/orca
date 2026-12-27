// Removing a paired machine retires the WSL hosts it relayed: their projects leave the sidebar with
// it, and a catalog read still out for one of them can't bring its section back.
import { afterEach, expect, it } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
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

afterEach(() => {
  setRelayedWslHosts([])
})

const REMOVED_HOST_ID = toRuntimeExecutionHostId(REMOVED_HOST)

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
