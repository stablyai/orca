// A WSL host's pairing repair rotates its pairing under the same id. Windows QA saw the host's
// projects purged (and the active workspace cleared) by it, though the distro and server were the same.
import { expect, it } from 'vitest'
import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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
  {
    hostKey = 'host-key-a',
    distroId = DISTRO_ID
  }: { hostKey?: string; distroId?: string | null } = {}
): PublicKnownRuntimeEnvironment {
  return publicRuntimeEnvironment({
    id,
    pairingRevision,
    hostKeyFingerprint: hostKey,
    orcadDeployment: {
      kind: 'wsl',
      distro: 'Ubuntu',
      ...(distroId ? { distroId } : {}),
      localPort: 41000,
      remotePort: 6800
    }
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

it('blocks a saved operation on a reused revision until the original machine is proven', () => {
  const id = 'wsl:Pending'
  const { setRuntimeEnvironments } = createTestStore().getState()
  const publish = (revision: number, hostKeyFingerprint?: string) =>
    setRuntimeEnvironments([{ ...wslHost(id, revision), hostKeyFingerprint }])
  publish(1)
  publish(2)
  publish(3, 'original')
  const original = captureRuntimeEnvironmentMachine(id)
  expect(original.isProven()).toBe(true)
  publish(4, 'original')
  expect(original.isProven()).toBe(true)
  publish(5)
  const skipped = captureRuntimeEnvironmentMachine(id)
  publish(4)
  const pending = captureRuntimeEnvironmentMachine(id)
  expect(pending.isCurrent()).toBe(true)
  expect(original.isProven()).toBe(false)
  publish(4, 'original')
  expect(original.isProven()).toBe(true)
  expect(pending.isProven()).toBe(true)
  expect(skipped.isProven()).toBe(false)
  setRuntimeEnvironments([])
  publish(3, 'original')
  publish(4, 'original')
  expect(original.isCurrent()).toBe(false)
})

it('invalidates a saved machine when a learned WSL GUID changes at the same revision', () => {
  const id = 'wsl:Restored'
  const store = storeWithProjectOn(id)
  store.getState().setRuntimeEnvironments([wslHost(id, 1, { distroId: null })])
  const original = captureRuntimeEnvironmentMachine(id)
  expect(original.isProven()).toBe(true)
  store.getState().setRuntimeEnvironments([wslHost(id, 2)])
  expect(original.isProven()).toBe(true)
  const registration = getRuntimeEnvironmentRegistration(id)
  store.getState().setRuntimeEnvironments([wslHost(id, 2, { distroId: null })])
  store.getState().setRuntimeEnvironments([wslHost(id, 2, { distroId: OTHER_DISTRO_ID })])
  expect(getRuntimeEnvironmentRegistration(id)).toBe(registration)
  expect(original.isCurrent()).toBe(false)
  expect(store.getState().repos.map((repo) => repo.id)).toEqual(['on-wsl'])
})

it('keeps them when only one side has learned the registry id yet', () => {
  const store = storeWithProjectOn('wsl:IdLearned')
  store.getState().setRuntimeEnvironments([wslHost('wsl:IdLearned', 2, { distroId: null })])
  expect(store.getState().repos.map((repo) => repo.id)).toEqual(['on-wsl'])
})

it('retires a WSL host whose id is re-paired as a hand-paired server with the same key', () => {
  const store = storeWithProjectOn('wsl:NowHandPaired')
  store.getState().setRuntimeEnvironments([
    publicRuntimeEnvironment({
      id: 'wsl:NowHandPaired',
      pairingRevision: 2,
      hostKeyFingerprint: 'host-key-a'
    })
  ])
  expect(store.getState().repos).toEqual([])
})

it.each([
  ['another server key', 'wsl:NewKey', { hostKey: 'host-key-b' }],
  ['a recreated distro of the same name', 'wsl:Recreated', { distroId: OTHER_DISTRO_ID }]
] as const)('retires a WSL host re-paired to %s', (_kind, id, change) => {
  const store = storeWithProjectOn(id)
  store.getState().setRuntimeEnvironments([wslHost(id, 2, change)])
  expect(store.getState().repos).toEqual([])
})
