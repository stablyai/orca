import { describe, expect, it, vi } from 'vitest'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

// Only the status read's part is under test: a computer serving settings to phones says so in its capabilities.
let mockCapabilities: string[] = []
vi.mock('../query/host-status-query', () => ({
  readHostStatusReply: async () => ({}),
  decodeHostStatusReply: () => null,
  hostConnectionEpoch: () => 'epoch-1'
}))
vi.mock('../transport/connection/host-status-probe-operations', () => ({
  readProbedHostCapabilities: () => mockCapabilities
}))
vi.mock('../query/host-read-client', () => ({ readViewBase: (client: unknown) => client }))
vi.mock('./host-bots-operations', () => ({
  botsListRead: {
    request: async () => ({}),
    interpret: () => ({ accepted: true, value: { bots: [], hideBotCreated: false } })
  }
}))
vi.mock('./host-bot-store', () => ({ pendingHostBotReads: new Map(), publishHostBots: vi.fn() }))
vi.mock('./bot-avatar-uploads', () => ({ noteListedBots: vi.fn() }))

const { hostBotsKey, readHostBots } = await import('./host-bots-read')

async function takesItems(capabilities: string[]) {
  mockCapabilities = capabilities
  const read = await readHostBots({} as RpcClient, hostBotsKey('mac-1'))
  return read.kind === 'bots' ? (read.takesItems ?? false) : null
}

describe("a computer's bot read", () => {
  it('offers settings when the computer serves them to phones', async () => {
    expect(await takesItems([BOTS_MOBILE_RUNTIME_CAPABILITY, BOTS_ITEMS_RUNTIME_CAPABILITY])).toBe(
      true
    )
  })

  it("doesn't offer them from an older computer", async () => {
    expect(await takesItems([BOTS_MOBILE_RUNTIME_CAPABILITY])).toBe(false)
  })
})
