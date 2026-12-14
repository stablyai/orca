// The Agents and Bots views' saved host filters lose a removed machine and the WSL hosts it relayed,
// as the sidebar's does: removed ids only, and a filter left with none falls back to All hosts.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createTestStore } from '../../testing/app-store-test-fixture'

const persisted = vi.hoisted((): Record<string, unknown>[] => [])
beforeEach(() => {
  persisted.length = 0
  vi.stubGlobal('window', {
    api: { ui: { set: async (patch: Record<string, unknown>) => void persisted.push(patch) } }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const RELAYED = toRuntimeExecutionHostId('relayed-wsl:desk-pc:wsl%3AUbuntu')
const KEPT = toRuntimeExecutionHostId('laptop')

it('prunes the removed machine and its relayed hosts from the Agents and Bots host filters', () => {
  const store = createTestStore()
  const machines = [
    publicRuntimeEnvironment({ id: 'desk-pc' }),
    publicRuntimeEnvironment({ id: 'laptop' })
  ]
  store.getState().setRuntimeEnvironments(machines)
  store.getState().setAgentsVisibleHostIds([toRuntimeExecutionHostId('desk-pc'), RELAYED, KEPT])
  store.getState().setBotsVisibleHostIds([RELAYED])
  persisted.length = 0

  store.getState().setRuntimeEnvironments(machines.filter((machine) => machine.id === 'laptop'))

  expect(store.getState().agentsVisibleHostIds).toEqual([KEPT])
  // Left with no host: All hosts, never an empty view.
  expect(store.getState().botsVisibleHostIds).toBeNull()
  // Saved, so a restart doesn't bring the removed ids back.
  expect(persisted).toEqual([{ agentsVisibleHostIds: [KEPT] }, { botsVisibleHostIds: null }])
})

it('keeps the Agents and Bots filters of a host re-paired under its id, which is still listed', () => {
  const store = createTestStore()
  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'wsl-ubuntu', pairingRevision: 1 })])
  const host = toRuntimeExecutionHostId('wsl-ubuntu')
  store.getState().setAgentsVisibleHostIds([host, 'local'])
  store.getState().setBotsVisibleHostIds([host])

  store
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'wsl-ubuntu', pairingRevision: 2 })])

  expect(store.getState().agentsVisibleHostIds).toEqual([host, 'local'])
  expect(store.getState().botsVisibleHostIds).toEqual([host])
})
