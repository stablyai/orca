// The Agents and Bots views' saved host filters lose a removed machine and the WSL hosts it relayed,
// as the sidebar's does: removed ids only, and a filter left with none falls back to All hosts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { createTestStore } from '../../testing/app-store-test-fixture'

const persisted = vi.hoisted((): Record<string, unknown>[] => [])
// The computers running this account's bots and bot groups, as the Bots menu reads them.
const botHosts = vi.hoisted((): { bots: ExecutionHostId[]; groups: ExecutionHostId[] } => ({
  bots: [],
  groups: []
}))
vi.mock('@/lib/bot-catalog-snapshot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBots: () => botHosts.bots.map((hostId) => ({ id: `bot-${hostId}`, hostId }))
}))
vi.mock('@/lib/bot-group-catalog-snapshot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotGroups: () => botHosts.groups.map((hostId) => ({ id: `group-${hostId}`, hostId }))
}))
beforeEach(() => {
  persisted.length = 0
  botHosts.bots = []
  botHosts.groups = []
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

// #68266 QA: removing W left the Bots filter at [Local]; Local runs no bot, so the menu listed
// neither it nor anything checked, and a re-paired W's bots stayed hidden behind "1 filter active".
describe('a pruned Bots filter the Bots menu cannot show', () => {
  const W = toRuntimeExecutionHostId('w')
  const machines = [
    publicRuntimeEnvironment({ id: 'w' }),
    publicRuntimeEnvironment({ id: 'laptop' })
  ]
  function removeW(bots: ExecutionHostId[], groups: ExecutionHostId[] = []) {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments(machines)
    store.getState().setAgentsVisibleHostIds([LOCAL_EXECUTION_HOST_ID, W])
    store.getState().setBotsVisibleHostIds([LOCAL_EXECUTION_HOST_ID, W])
    botHosts.bots = bots
    botHosts.groups = groups
    store.getState().setRuntimeEnvironments(machines.filter((machine) => machine.id === 'laptop'))
    return store.getState()
  }

  it('falls back to All hosts when no kept host runs a bot; Agents keeps Local', () => {
    const state = removeW([KEPT])

    expect(state.botsVisibleHostIds).toBeNull()
    // Local is a real Agents choice, listed with or without bots.
    expect(state.agentsVisibleHostIds).toEqual([LOCAL_EXECUTION_HOST_ID])
  })

  it.each<[string, ExecutionHostId[], ExecutionHostId[]]>([
    ['a bot', [LOCAL_EXECUTION_HOST_ID], []],
    ['only a bot group', [], [LOCAL_EXECUTION_HOST_ID]]
  ])('keeps the pruned filter while a kept host runs %s', (_label, bots, groups) => {
    expect(removeW(bots, groups).botsVisibleHostIds).toEqual([LOCAL_EXECUTION_HOST_ID])
  })

  it('keeps the filter while any kept host runs a bot, though another runs none', () => {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments(machines)
    store.getState().setBotsVisibleHostIds([LOCAL_EXECUTION_HOST_ID, KEPT, W])
    botHosts.bots = [KEPT]

    store.getState().setRuntimeEnvironments(machines.filter((machine) => machine.id === 'laptop'))

    expect(store.getState().botsVisibleHostIds).toEqual([LOCAL_EXECUTION_HOST_ID, KEPT])
  })

  it('keeps a managed server saved by its SSH id whose bots run under its server id', () => {
    const server = publicRuntimeEnvironment({
      id: 'srv',
      orcadDeployment: {
        kind: 'ssh',
        sshTargetId: 'box',
        sshTargetGeneration: 1,
        localPort: 6768,
        remotePort: 6768
      }
    })
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([server, ...machines])
    const sshRow = toSshExecutionHostId('box')
    store.getState().setBotsVisibleHostIds([sshRow, W])
    botHosts.bots = [toRuntimeExecutionHostId('srv')]

    store.getState().setRuntimeEnvironments([server])

    expect(store.getState().botsVisibleHostIds).toEqual([sshRow])
  })

  it("keeps a managed server's row whose bots run under its SSH id", () => {
    const server = publicRuntimeEnvironment({
      id: 'srv',
      orcadDeployment: {
        kind: 'ssh',
        sshTargetId: 'box',
        sshTargetGeneration: 1,
        localPort: 6768,
        remotePort: 6768
      }
    })
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([server, ...machines])
    const serverRow = toRuntimeExecutionHostId('srv')
    store.getState().setBotsVisibleHostIds([serverRow, W])
    botHosts.bots = [toSshExecutionHostId('box')]

    store.getState().setRuntimeEnvironments([server])

    expect(store.getState().botsVisibleHostIds).toEqual([serverRow])
  })

  it("doesn't count a shared agent's host, which the Bots menu never lists", async () => {
    const shared = await import('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog')
    const spy = vi
      .spyOn(shared, 'isSharedBotHost')
      .mockImplementation((hostId) => hostId === LOCAL_EXECUTION_HOST_ID)
    expect(removeW([LOCAL_EXECUTION_HOST_ID]).botsVisibleHostIds).toBeNull()
    spy.mockRestore()
  })
})
