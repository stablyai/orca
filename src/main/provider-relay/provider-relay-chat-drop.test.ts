import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayError } from '../daemon/protocol/provider-relay-error'
import { providerRelayChannel } from './provider-relay-channel'
import {
  closeDeletedChatEndedRelays,
  stopListedDedicatedProviderRelay
} from './provider-relay-chat-drop'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay,
  rememberKeptProviderRelay
} from './provider-relay-launch-inventory'
import { watchProviderRelayClient } from './provider-relay-instance-signals'
import { oweKeptAgentStop } from '../native-chat/agent-session-wire/termination/structured-agent-session-owed-agent-stop'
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
  forgetListedProviderRelayChat('chat-stays-closed')
  forgetListedProviderRelayChat('chat-reopened')
  forgetListedProviderRelayChat('chat-reopen-mid-retry')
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

  it('ends a closed chat once its daemon is back, never one reopened meanwhile', async () => {
    const chats = ['chat-stays-closed', 'chat-reopened']
    const daemon = { closeThrows: true, listThrows: true }
    const { client, relays, closeCalls } = fakeDaemonClient(daemon)
    watchProviderRelayClient(client)
    installProviderRelayRunGate(async () => 'unknown')
    for (const chatKey of chats) {
      const info = liveRelayInfo(chatKey, `relay-${chatKey}`)
      relays.set(info.relayId, info)
      rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })
    }
    const closed = new Set(chats)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the remembered stop reads only these members.
    const context = {
      deps: {
        store: {
          getRecord: (sessionId: string) => ({
            sessionId,
            provider: 'claude',
            providerHandleChain: [],
            lease: { runtimeFence: 1 },
            lastRunPlacement: {
              kind: 'relayed',
              fence: 1,
              relayId: `relay-${sessionId}`,
              daemon: { instance: 'd1', pid: 1, startedAtMs: 1 },
              agent: { hostId: 'local', pid: 4242, processStartTimeMs: 1, spawnToken: 'token' }
            }
          }),
          isSessionExplicitlyClosed: (sessionId: string) => closed.has(sessionId)
        }
      },
      sessions: new Map(),
      runtimeState: { startFlights: new Map(), acquireAborts: new Map() }
    } as unknown as Parameters<typeof oweKeptAgentStop>[0]
    const attempts: Promise<void>[] = []
    const serialize = (_: string, task: () => Promise<void>) => {
      const attempt = task()
      attempts.push(attempt)
      return attempt
    }
    for (const chatKey of chats) {
      expect(oweKeptAgentStop(context, serialize, chatKey, 'user-close')).toBe(false)
    }

    closed.delete('chat-reopened')
    daemon.closeThrows = false
    daemon.listThrows = false
    client.connectedListeners.each((hello) => hello())
    await Promise.all(attempts)

    expect(attempts).toHaveLength(2)
    expect(closeCalls).toEqual(['relay-chat-stays-closed'])
    expect([...relays.keys()]).toEqual(['relay-chat-reopened'])
  })

  it('aborts a dedicated close if the chat reopens while the run gate is pending', async () => {
    const chatKey = 'chat-reopen-mid-retry'
    const info = liveRelayInfo(chatKey, 'relay-mid-retry')
    const { client, relays, closeCalls } = fakeDaemonClient()
    relays.set(info.relayId, info)

    let stillClosed = true
    installProviderRelayRunGate(async () => {
      rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })
      stillClosed = false
      return 'kept'
    })
    expect(await stopListedDedicatedProviderRelay(chatKey, () => stillClosed)).toBe(false)
    expect(closeCalls).toEqual([])
    expect(relays.has(info.relayId)).toBe(true)
  })
})

it('closes only ended agents of the deleted chat on a daemon that lists every chat', async () => {
  const { client, relays, closeCalls } = fakeDaemonClient()
  const ended = { code: 0, signal: null }
  const add = (chatKey: string, relayId: string, fields: Partial<ProviderRelayInfo>) =>
    relays.set(relayId, { ...liveRelayInfo(chatKey, relayId), ...fields })
  add('deleted', 'ended-unread', { exit: ended, nextSeq: 3 })
  add('deleted', 'running', {})
  add('deleted', 'read-by-another-app', { exit: ended, attached: true })
  add('kept', 'other-chat-unread', { exit: ended, nextSeq: 3 })
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '0.0.0',
    idleStopMs: () => null
  })

  await closeDeletedChatEndedRelays(['deleted'])
  expect(closeCalls).toEqual(['ended-unread'])
})
