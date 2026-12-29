import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayError } from '../daemon/protocol/provider-relay-error'
import { providerRelayChannel } from './provider-relay-channel'
import { stopListedDedicatedProviderRelay } from './provider-relay-chat-drop'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay,
  rememberKeptProviderRelay
} from './provider-relay-launch-inventory'
import { installProviderRelayRoute } from './provider-relay-route'
import { installProviderRelayRunGate } from './provider-relay-run-liveness'

const liveRelayInfo = (chatKey: string, relayId: string): ProviderRelayInfo => ({
  relayId,
  chatKey,
  agent: 'codex-app-server',
  pid: 4242,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

function fakeDaemonClient(
  options: {
    closeLeavesLive?: boolean
    closeResult?: Record<string, unknown>
    closeThrows?: boolean
    listThrows?: boolean
  } = {}
) {
  const relays = new Map<string, ProviderRelayInfo>()
  const closeCalls: string[] = []
  const client = {
    connectedListeners: new DaemonClientListeners<() => void>(),
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce: 'd1' }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
      if (type === 'relayClose' && payload?.relayId) {
        closeCalls.push(payload.relayId)
        if (options.closeThrows) {
          throw new ProviderRelayError('relay_not_found')
        }
        const result = options.closeResult ?? { closed: !options.closeLeavesLive }
        if (!options.closeLeavesLive && result.closed !== false) {
          relays.delete(payload.relayId)
        }
        return result
      }
      if (type === 'relayList') {
        if (options.listThrows) {
          throw new Error('Daemon disconnected')
        }
        const listed = payload?.relayIds
          ? payload.relayIds.flatMap((id) => {
              const found = relays.get(id)
              return found ? [found] : []
            })
          : [...relays.values()]
        return { relays: listed, daemonInstance: 'd1', closesFinishedRelays: true }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel uses only these DaemonClient members.
  return { client: client as unknown as DaemonClient, relays, closeCalls }
}

afterEach(() => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  forgetListedProviderRelayChat('chat-first-attempt')
  forgetListedProviderRelayChat('chat-unproven-stop')
  forgetListedProviderRelayChat('chat-unproven-tree')
  forgetListedProviderRelayChat('chat-older-daemon')
  forgetListedProviderRelayChat('chat-stale-missing')
  forgetListedProviderRelayChat('chat-stale-unreachable')
  forgetListedProviderRelayChat('chat-unproven-uncached')
})

describe('stopListedDedicatedProviderRelay', () => {
  it('refuses deletion and keeps the relay listed when close resolves but the process stays live', async () => {
    const chatKey = 'chat-unproven-stop'
    const info = liveRelayInfo(chatKey, 'relay-still-live')
    const { client, relays, closeCalls } = fakeDaemonClient({ closeLeavesLive: true })
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(closeCalls).toEqual(['relay-still-live'])
    expect(keptProviderRelay(chatKey)?.info.relayId).toBe('relay-still-live')
  })

  it('refuses deletion when relayClose reports unproven tree teardown even if root exit is set', async () => {
    const chatKey = 'chat-unproven-tree'
    const info: ProviderRelayInfo = {
      ...liveRelayInfo(chatKey, 'relay-tree-live'),
      exit: { code: 0, signal: null }
    }
    const { client, relays, closeCalls } = fakeDaemonClient({ closeResult: { closed: false } })
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(closeCalls).toEqual(['relay-tree-live'])
    expect(keptProviderRelay(chatKey)?.info.relayId).toBe('relay-tree-live')
  })

  it('ends the agent on a retry after the daemon answered neither close nor list', async () => {
    const chatKey = 'chat-stale-unreachable'
    const info = liveRelayInfo(chatKey, 'relay-unreachable')
    const daemon = { closeThrows: true, listThrows: true }
    const { client, relays, closeCalls } = fakeDaemonClient(daemon)
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })
    installProviderRelayRunGate(async () => 'unknown')

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(keptProviderRelay(chatKey)?.info.relayId).toBe('relay-unreachable')

    daemon.closeThrows = false
    daemon.listThrows = false
    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(true)
    expect(closeCalls).toEqual(['relay-unreachable', 'relay-unreachable'])
    expect(relays.size).toBe(0)
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })
})
