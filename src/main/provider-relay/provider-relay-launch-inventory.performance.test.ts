// Perf contract for #47783: a slow close of a relay this build can't reattach is sent once, not
// once per ask; and N or 10N such closes, held, never hold up the launch listing the chats this
// build reattaches wait on: they run a fixed few at a time, each once, beside it.
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'

const unsupported = (relayId: string): ProviderRelayInfo => ({
  relayId,
  chatKey: `chat-of-${relayId}`,
  agent: 'agent-of-a-newer-build',
  pid: 1,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

function daemonWithStuckClose(instance: string, relays: () => ProviderRelayInfo[]) {
  const closes: string[] = []
  const pending: (() => void)[] = []
  const client = {
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: 1,
      startedAtMs: 1,
      launchNonce: instance
    }),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: (type: string, payload?: { relayId?: string }) => {
      if (type === 'relayList') {
        return Promise.resolve({ relays: relays(), daemonInstance: instance })
      }
      if (type === 'relayClose') {
        closes.push(payload?.relayId ?? '')
        return new Promise<void>((resolve) => pending.push(resolve))
      }
      return Promise.resolve({})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing and its cleanup read only these members.
  const daemonClient = client as unknown as DaemonClient
  return {
    client: daemonClient,
    closes,
    release: () => pending.splice(0).forEach((resolve) => resolve())
  }
}

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

it('sends one close per relay however many fresh asks arrive while it is pending', async () => {
  for (const asks of [100, 1_000]) {
    vi.resetModules()
    const inventory = await import('./provider-relay-launch-inventory')
    let listed = [unsupported('r-1')]
    const { client, closes, release } = daemonWithStuckClose(`start-${asks}`, () => listed)
    for (let i = 0; i < asks; i += 1) {
      void inventory.listProviderRelayInstance(client, `start-${asks}`, true)
      await flush()
    }
    expect(closes).toEqual(['r-1'])
    // Once that cleanup ends, a new relay this build can't reattach is still ended.
    release()
    await flush()
    listed = [unsupported('r-2')]
    void inventory.listProviderRelayInstance(client, `start-${asks}`, true)
    await flush()
    expect(closes).toEqual(['r-1', 'r-2'])
    release()
  }
})

it('lists at launch while N and 10N unsupported closes are held, a few at a time', async () => {
  for (const count of [100, 1_000]) {
    vi.resetModules()
    const inventory = await import('./provider-relay-launch-inventory')
    inventory.registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
    const listed = [
      { ...unsupported('kept'), chatKey: 'kept-chat', agent: 'claude' },
      ...Array.from({ length: count }, (_, index) => unsupported(`r-${index}`))
    ]
    const { client, closes, release } = daemonWithStuckClose(`launch-${count}`, () => listed)
    // The launch listing every kept chat's reattach waits on settles with every close held.
    await inventory.listKeptProviderRelays(async () => [client])
    await flush()
    expect(closes).toHaveLength(8)
    let ended = false
    void inventory.unsupportedProviderRelayEnded('chat-of-r-0')?.then(() => {
      ended = true
    })
    await flush()
    expect(ended).toBe(false)
    while (closes.length < count) {
      release()
      await flush()
      expect(closes.length).toBeLessThanOrEqual(count)
    }
    release()
    await flush()
    expect(ended).toBe(true)
    expect(new Set(closes).size).toBe(count)
    expect(closes).not.toContain('kept')
  }
})
