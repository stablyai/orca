// Perf contract: ending a host's chats admits a fixed number of closes at a time, for its open
// chats and for its daemon's kept agents alike, while still reaching every one of them.
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

function gauge() {
  let inFlight = 0
  let peak = 0
  let done = 0
  return {
    run: async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 0))
      inFlight -= 1
      done += 1
    },
    read: () => ({ peak, done })
  }
}

it('closes N and 10N chats and agents a bounded few at a time', async () => {
  for (const count of [100, 1_000]) {
    vi.resetModules()
    const registry =
      await import('../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
    const route = await import('../../../provider-relay/provider-relay-route')
    const { endStructuredAgentSessionHostChats } =
      await import('./structured-agent-session-host-chat-ending')
    const chatCloses = gauge()
    const relayCloses = gauge()
    const relays = Array.from({ length: count }, (_, index) => ({
      relayId: `relay-${index}`,
      chatKey: `kept-${index}`,
      agent: 'claude',
      pid: index + 1,
      spawnedAtMs: 1,
      attached: false,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0
    }))
    const client = {
      onEvent: () => () => {},
      request: (type: string) =>
        type === 'relayList' ? Promise.resolve({ relays }) : relayCloses.run()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ending reads only list and close.
    const daemon = client as unknown as DaemonClient
    route.installProviderRelayRoute({
      current: async () => daemon,
      all: async () => [daemon],
      appVersion: '0.0.0',
      idleStopMs: () => null
    })
    const host = {
      loadedSessionIds: () => Array.from({ length: count }, (_, index) => `chat-${index}`),
      close: chatCloses.run,
      deps: { store: { getRecord: () => null } },
      mutations: { rebindKeptAgent: async () => 'unresolved' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ending reads only these members.
    registry.setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    expect(await endStructuredAgentSessionHostChats()).toEqual({ chats: count, relays: count })
    expect(chatCloses.read()).toEqual({ peak: 8, done: count })
    expect(relayCloses.read()).toEqual({ peak: 8, done: count })
    registry.setStructuredAgentSessionHost(null)
  }
})
