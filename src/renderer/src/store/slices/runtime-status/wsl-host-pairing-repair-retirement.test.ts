// A WSL host's pairing repair rotates its pairing under the same id. Windows QA saw the host's
// projects purged (and the active workspace cleared) by it, though the distro and server were the same.
import { expect, it } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'

const DISTRO_ID = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0'
const OTHER_DISTRO_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'

function wslHost(
  id: string,
  pairingRevision: number,
  { hostKey = 'host-key-a', distroId = DISTRO_ID }: { hostKey?: string; distroId?: string } = {}
): PublicKnownRuntimeEnvironment {
  return publicRuntimeEnvironment({
    id,
    pairingRevision,
    hostKeyFingerprint: hostKey,
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', distroId, localPort: 41000, remotePort: 6800 }
  })
}

function storeWithProjectOn(id: string) {
  const store = createTestStore()
  store.getState().setRuntimeEnvironments([wslHost(id, 1)])
  const repo: Repo = {
    id: 'on-wsl',
    path: '/home/me/project',
    displayName: 'project',
    badgeColor: '#fff',
    worktreeBasePath: '/home/me/work',
    addedAt: 1_700_000_000_000,
    executionHostId: toRuntimeExecutionHostId(id)
  }
  seedStore(store, { repos: [repo] })
  return store
}

it("keeps a WSL host's projects through a pairing repair of the same distro and server", () => {
  const store = storeWithProjectOn('wsl:Repaired')
  store.getState().setRuntimeEnvironments([wslHost('wsl:Repaired', 2)])
  expect(store.getState().repos.map((repo) => repo.id)).toEqual(['on-wsl'])
})

it.each([
  ['another server key', 'wsl:NewKey', { hostKey: 'host-key-b' }],
  ['a recreated distro of the same name', 'wsl:Recreated', { distroId: OTHER_DISTRO_ID }]
] as const)('retires a WSL host re-paired to %s', (_kind, id, change) => {
  const store = storeWithProjectOn(id)
  store.getState().setRuntimeEnvironments([wslHost(id, 2, change)])
  expect(store.getState().repos).toEqual([])
})

it('still purges a removed WSL host', () => {
  const store = storeWithProjectOn('wsl:Removed')
  store.getState().setRuntimeEnvironments([])
  expect(store.getState().repos).toEqual([])
})
