import { describe, expect, it, vi } from 'vitest'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

// Only the relay's part is under test: a server's settings open through its paired computer.
let mockCapabilities: string[] = []
vi.mock('../query/host-status-query', () => ({
  readHostStatusReply: async () => ({}),
  hostConnectionEpoch: () => 'epoch-1'
}))
vi.mock('../transport/connection/host-status-probe-operations', () => ({
  readProbedHostStatus: () => ({ status: { capabilities: mockCapabilities } })
}))
vi.mock('../worktree/execution-hosts/execution-host-scoped-rpc-client', () => ({
  relaysToServers: () => true,
  scopeRpcClientToExecutionHost: (_client: unknown, hostId: string) => ({ hostId })
}))
vi.mock('../worktree/execution-hosts/server-workspace-operations', () => ({
  relayHostsListRead: {
    request: async () => ({}),
    interpret: () => ({
      accepted: true,
      value: [{ hostId: 'runtime:server', label: 'Server', relay: 'ready' }]
    })
  }
}))
vi.mock('./bot-link-connection-read', () => ({ readWhileBotLinkConnected: vi.fn() }))
vi.mock('./host-bots-read', () => ({
  hostBotsKey: (paired: string, exec = 'local') => `${paired}\n${exec}`,
  // Both computers serve settings to phones themselves.
  readHostBots: async () => ({ kind: 'bots', bots: [], takesItems: true })
}))

const { readBotComputerAnswers } = await import('./bot-link-host-reads')

async function settingsByComputer(capabilities: string[]) {
  mockCapabilities = capabilities
  const answers = await readBotComputerAnswers({} as RpcClient, 'mac-1')
  return answers.map((entry) =>
    entry.answer.kind === 'bots' ? (entry.answer.takesItems ?? false) : null
  )
}

describe("a relayed server's settings", () => {
  it('are offered when its paired computer passes them on', async () => {
    expect(await settingsByComputer([BOTS_ITEMS_RUNTIME_CAPABILITY])).toEqual([true, true])
  })

  it("are not offered through a paired computer that can't pass them on", async () => {
    // The paired computer's own answer is its read as it came.
    expect(await settingsByComputer([])).toEqual([true, false])
  })
})
