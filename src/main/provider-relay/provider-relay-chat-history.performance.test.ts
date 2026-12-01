// Retention contract: what a run learns about chats (reattached from the last run, idle-stopped)
// leaves with a deleted chat, and a shared server's key never becomes chat history, so N and 10N
// retired chats leave nothing behind but the chats that remain.
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'

const INSTANCE = 'daemon-start'

const idleStopped = (chatKey: string, agent: string): ProviderRelayInfo => ({
  relayId: `relay-${chatKey}`,
  chatKey,
  agent,
  pid: 1,
  spawnedAtMs: 1,
  attached: false,
  exit: { code: 0, signal: null, idleStopped: true },
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

function daemon(relays: ProviderRelayInfo[]): DaemonClient {
  const client = {
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: 1,
      startedAtMs: 1,
      launchNonce: INSTANCE
    }),
    isConnected: () => true,
    connectedListeners: new Set<() => void>(),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: (type: string) =>
      Promise.resolve(type === 'relayList' ? { relays, daemonInstance: INSTANCE } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch listing reads only these members.
  return client as unknown as DaemonClient
}

it.skipIf(process.platform === 'win32')(
  'keeps no history for deleted chats or shared servers at N and 10N',
  async () => {
    for (const chats of [100, 1_000]) {
      vi.resetModules()
      const route = await import('./provider-relay-route')
      const inventory = await import('./provider-relay-launch-inventory')
      const relays = await import('./app-provider-relays')
      inventory.registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
      inventory.registerReattachableProviderRelayAgent('codex-shared', {
        provider: 'codex',
        shared: { dropped: () => {} }
      })
      const keys = Array.from({ length: chats }, (_, index) => `chat-${index}`)
      const listed = [
        ...keys.map((key) => idleStopped(key, 'claude')),
        ...keys.map((key) => idleStopped(`codex-pool:${key}`, 'codex-shared'))
      ]
      const client = daemon(listed)
      route.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '0.0.0',
        idleStopMs: () => null
      })
      await inventory.listKeptProviderRelays(async () => [client])
      for (const key of keys) {
        inventory.noteProviderRelayReattachedFromLastRun(key)
      }
      // Only chats' own agents are history; the shared servers' keys aren't.
      expect(relays.providerRelayChatsIdleStoppedThisRun().size).toBe(chats)
      // The surviving chat keeps what this run learned; every deleted one leaves nothing.
      for (const key of keys.slice(1)) {
        relays.dropListedProviderRelay(key)
      }
      expect([...relays.providerRelayChatsIdleStoppedThisRun()]).toEqual(['chat-0'])
      expect(relays.providerRelayKeptFromLastRun('chat-0')).toBe(true)
      expect(keys.slice(1).some((key) => relays.providerRelayKeptFromLastRun(key))).toBe(false)
    }
  }
)
