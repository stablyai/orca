import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel } from './provider-relay-channel'
import { stopListedDedicatedProviderRelay } from './provider-relay-chat-drop'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay,
  rememberKeptProviderRelay
} from './provider-relay-launch-inventory'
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
  options: { closeLeavesLive?: boolean; closeResult?: Record<string, unknown> } = {}
) {
  const relays = new Map<string, ProviderRelayInfo>()
  const closeCalls: string[] = []
  const client = {
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce: 'd1' }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
      if (type === 'relayClose' && payload?.relayId) {
        closeCalls.push(payload.relayId)
        if (!options.closeLeavesLive && options.closeResult?.closed !== false) {
          relays.delete(payload.relayId)
        }
        return options.closeResult ?? {}
      }
      if (type === 'relayList') {
        const listed = payload?.relayIds
          ? payload.relayIds.flatMap((id) => {
              const found = relays.get(id)
              return found ? [found] : []
            })
          : [...relays.values()]
        return { relays: listed }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel uses only these DaemonClient members.
  return { client: client as unknown as DaemonClient, relays, closeCalls }
}

afterEach(() => {
  installProviderRelayRunGate(null)
  forgetListedProviderRelayChat('chat-first-attempt')
  forgetListedProviderRelayChat('chat-unproven-stop')
  forgetListedProviderRelayChat('chat-unproven-tree')
})

describe('stopListedDedicatedProviderRelay', () => {
  it('discovers, closes, and proves stop for a newly discovered dedicated kept relay on the first attempt', async () => {
    const chatKey = 'chat-first-attempt'
    const info = liveRelayInfo(chatKey, 'relay-discovered')
    const { client, relays, closeCalls } = fakeDaemonClient()
    relays.set(info.relayId, info)

    installProviderRelayRunGate(async (key) => {
      if (key === chatKey) {
        rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })
        return 'kept'
      }
      return 'gone'
    })

    expect(keptProviderRelay(chatKey)).toBeUndefined()
    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(true)
    expect(closeCalls).toEqual(['relay-discovered'])
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })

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
})
