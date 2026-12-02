// Guards PR #52840: asking which chats still run lists only the relays asked about, and never
// connects a newer Orca's daemon that nothing connected.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'

vi.mock('../daemon/providers/routing/daemon-newer-protocol-relay-clients', () => ({
  isNewerDaemonRelayClient: (client: { newer?: boolean }) => client.newer === true
}))

const { providerRelayRunningChats, providerRelayRunningRelays } =
  await import('./provider-relay-running-chats')
const { installProviderRelayRoute } = await import('./provider-relay-route')

const relay = (index: number): ProviderRelayInfo => ({
  relayId: `relay-${index}`,
  chatKey: `chat-${index}`,
  agent: 'antigravity',
  pid: 1000 + index,
  spawnedAtMs: 0,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

/** A daemon from before the chat filter: it honors `relayIds` alone, and counts the rows it sends. */
function relayIdDaemon(relays: number, options: { newer?: true; connected?: boolean } = {}) {
  const all = Array.from({ length: relays }, (_, index) => relay(index))
  const requests: unknown[] = []
  const daemon = {
    all,
    rows: 0,
    connects: 0,
    requests,
    newer: options.newer,
    isConnected: () => options.connected !== false,
    ensureConnectedWithin: async () => void daemon.connects++,
    getDaemonIdentity: () => ({ providerRelay: true }),
    onEvent: () => () => {},
    request: async (_type: string, payload?: { relayIds?: string[] }) => {
      daemon.requests.push(payload)
      const named = payload?.relayIds
      const listed = named ? all.filter((info) => named.includes(info.relayId)) : all
      daemon.rows += listed.length
      return { relays: listed }
    }
  }
  return daemon
}

function route(...clients: ReturnType<typeof relayIdDaemon>[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fakes implement every DaemonClient member the lookup calls.
  const daemons = clients as unknown as DaemonClient[]
  installProviderRelayRoute({
    current: async () => daemons[0],
    all: async () => daemons,
    appVersion: 'test',
    idleStopMs: () => null
  })
}

afterEach(() => installProviderRelayRoute(null))

describe('running chats', () => {
  it.each([100, 1_000])(
    'asks a daemon with %i relays about a held agy by its relay alone',
    async (relays) => {
      const daemon = relayIdDaemon(relays)
      route(daemon)
      const running = await providerRelayRunningChats([{ chatKey: 'chat-7', relayId: 'relay-7' }])
      expect(running).toEqual(new Set(['chat-7']))
      // One row, however many relays the daemon runs.
      expect(daemon.rows).toBe(1)
      expect(daemon.requests).toEqual([{ relayIds: ['relay-7'] }])
    }
  )

  it('groups a chat running many relays without copying its relay ids per relay', async () => {
    // Array iterations during one lookup barely change from 100 to 1,000 relays of one chat, where
    // a copy per relay would add one iteration per relay.
    const iterations = async (relays: number) => {
      const daemon = relayIdDaemon(relays)
      daemon.all.forEach((info, index) => {
        info.chatKey = 'shared'
        info.exit = index === 0 ? { code: 0, signal: null } : null
      })
      route(daemon)
      let count = 0
      // A plain wrapper, not a spy: recording a spy's calls iterates arrays and would recurse.
      const original = Array.prototype[Symbol.iterator]
      Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        count += 1
        return original.call(this)
      }
      let running: Awaited<ReturnType<typeof providerRelayRunningRelays>>
      try {
        running = await providerRelayRunningRelays([{ chatKey: 'shared' }])
      } finally {
        Array.prototype[Symbol.iterator] = original
      }
      // Every running relay, the exited one left out.
      expect(running?.relaysByChat.get('shared')).toEqual(
        daemon.all.slice(1).map((info) => info.relayId)
      )
      return count
    }
    const small = await iterations(100)
    expect((await iterations(1_000)) - small).toBeLessThan(100)
  })

  it("leaves a newer Orca's unconnected daemon unknown without connecting it", async () => {
    const newer = relayIdDaemon(10, { newer: true, connected: false })
    route(relayIdDaemon(10), newer)
    expect(await providerRelayRunningChats([{ chatKey: 'chat-1', relayId: 'relay-1' }])).toBeNull()
    expect(newer.connects).toBe(0)
    expect(newer.requests).toEqual([])
  })
})
