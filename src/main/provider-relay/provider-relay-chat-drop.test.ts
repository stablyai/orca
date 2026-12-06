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
import { installProviderRelayRecords } from './provider-relay-placed-records'
import { registerSharedProviderRelayAgent } from './provider-relay-shared-agents'
import { relayed } from '../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'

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
    /** The daemon start answering after relayClose (a restart mid-delete). */
    startAfterClose?: string
  } = {}
) {
  let launchNonce = 'd1'
  const relays = new Map<string, ProviderRelayInfo>()
  const closeCalls: string[] = []
  const client = {
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
      if (type === 'relayClose' && payload?.relayId) {
        closeCalls.push(payload.relayId)
        launchNonce = options.startAfterClose ?? launchNonce
        if (options.closeThrows) {
          throw new Error('Relay not found')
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
  installProviderRelayRecords(null)
  forgetListedProviderRelayChat('chat-first-attempt')
  forgetListedProviderRelayChat('chat-unproven-stop')
  forgetListedProviderRelayChat('chat-unproven-tree')
  forgetListedProviderRelayChat('chat-older-daemon')
  forgetListedProviderRelayChat('chat-stale-missing')
  forgetListedProviderRelayChat('chat-stale-unreachable')
  forgetListedProviderRelayChat('chat-shared-part')
  forgetListedProviderRelayChat('chat-unrecorded-unreachable')
  forgetListedProviderRelayChat('chat-unrecorded-relay')
  forgetListedProviderRelayChat('chat-other-run')
  forgetListedProviderRelayChat('chat-no-start')
  forgetListedProviderRelayChat('chat-restarted-list')
  forgetListedProviderRelayChat('chat-restarted-close')
})

/** The chat's record names its relayed run on daemon start `d1` (the start the fake client answers for). */
function recordRun(chatKey: string, relayId: string): void {
  const record = agentSessionRecordFixture({
    sessionId: chatKey,
    provider: 'codex',
    lastRunPlacement: { ...relayed(1, 2, 'd1'), relayId }
  })
  installProviderRelayRecords({
    get: (id) => (id === chatKey ? record : null),
    list: () => []
  })
}

describe('stopListedDedicatedProviderRelay', () => {
  it('discovers, closes, and proves stop for a newly discovered dedicated kept relay on the first attempt', async () => {
    const chatKey = 'chat-first-attempt'
    const info = liveRelayInfo(chatKey, 'relay-discovered')
    const { client, relays, closeCalls } = fakeDaemonClient()
    relays.set(info.relayId, info)

    installProviderRelayRunGate(async (key) => {
      if (key === chatKey) {
        rememberKeptProviderRelay(chatKey, {
          channel: providerRelayChannel(client),
          info,
          daemonInstance: 'd1'
        })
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
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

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
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(closeCalls).toEqual(['relay-tree-live'])
    expect(keptProviderRelay(chatKey)?.info.relayId).toBe('relay-tree-live')
  })

  it('fails closed when an older daemon returns {} without explicit closed proof', async () => {
    const chatKey = 'chat-older-daemon'
    const info = liveRelayInfo(chatKey, 'relay-old-daemon')
    const { client, relays } = fakeDaemonClient({ closeResult: {} })
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
  })

  it('recovers from a stale live snapshot when relayClose throws and relayList proves the relay gone', async () => {
    const chatKey = 'chat-stale-missing'
    const info = liveRelayInfo(chatKey, 'relay-already-gone')
    const { client } = fakeDaemonClient({ closeThrows: true })
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    recordRun(chatKey, info.relayId)

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(true)
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })

  it('re-asks the run gate when a stale live relay daemon is unreachable', async () => {
    const chatKey = 'chat-stale-unreachable'
    const info = liveRelayInfo(chatKey, 'relay-old-daemon-dead')
    const { client } = fakeDaemonClient({ closeThrows: true, listThrows: true })
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    recordRun(chatKey, info.relayId)
    installProviderRelayRunGate(async () => 'gone')

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(true)
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })

  it('refuses deletion when no run gate is installed to prove an unlisted run gone', async () => {
    expect(await stopListedDedicatedProviderRelay('chat-no-gate')).toBe(false)
  })

  it('refuses deletion when an unreachable daemon leaves no run gate to re-ask', async () => {
    const chatKey = 'chat-stale-unreachable'
    const info = liveRelayInfo(chatKey, 'relay-old-daemon-dead')
    const { client } = fakeDaemonClient({ closeThrows: true, listThrows: true })
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    recordRun(chatKey, info.relayId)

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
  })

  it('keeps an unreachable listed relay with no recorded run even when the gate says gone', async () => {
    const chatKey = 'chat-unrecorded-unreachable'
    const info = liveRelayInfo(chatKey, 'relay-unreachable')
    const { client } = fakeDaemonClient({ closeThrows: true, listThrows: true })
    const asked: string[] = []
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    installProviderRelayRunGate(async (key) => {
      asked.push(key)
      return 'gone'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(asked).toEqual([])
    expect(keptProviderRelay(chatKey)?.info).toEqual(info)
  })

  it('refuses deletion when the close is answered by another daemon start', async () => {
    const chatKey = 'chat-restarted-close'
    const info = liveRelayInfo(chatKey, 'relay-restarted-close')
    const { client, relays } = fakeDaemonClient({ startAfterClose: 'd2' })
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
  })

  it('refuses deletion when a failed close is followed by an empty list from another daemon start', async () => {
    const chatKey = 'chat-restarted-list'
    const info = liveRelayInfo(chatKey, 'relay-restarted-list')
    const { client } = fakeDaemonClient({ closeThrows: true, startAfterClose: 'd2' })
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    recordRun(chatKey, info.relayId)
    installProviderRelayRunGate(async () => 'unknown')

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
  })

  it('refuses deletion of a listed relay whose row names no daemon start', async () => {
    const chatKey = 'chat-no-start'
    const info = liveRelayInfo(chatKey, 'relay-no-start')
    const { client, relays, closeCalls } = fakeDaemonClient()
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, { channel: providerRelayChannel(client), info })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(closeCalls).toEqual([])
  })

  it("refuses deletion of a listed relay that isn't the chat's recorded run", async () => {
    const chatKey = 'chat-other-run'
    recordRun(chatKey, 'recorded-relay')
    const info = liveRelayInfo(chatKey, 'relay-of-another-run')
    const { client, relays, closeCalls } = fakeDaemonClient()
    relays.set(info.relayId, info)
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    expect(closeCalls).toEqual([])
  })

  it("refuses deletion when a restart leaves only a record-level 'gone' for a relay no run was recorded for", async () => {
    const chatKey = 'chat-unrecorded-relay'
    const info = liveRelayInfo(chatKey, 'relay-unrecorded')
    const { client } = fakeDaemonClient({ closeThrows: true, startAfterClose: 'd2' })
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })
    installProviderRelayRunGate(async () => 'gone')

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
  })

  it("refuses deletion of a shared agent's relay unless this chat's part is proven ended", async () => {
    const chatKey = 'chat-shared-part'
    registerSharedProviderRelayAgent('shared-test-agent', { dropped: () => {} })
    const info = { ...liveRelayInfo(chatKey, 'relay-shared'), agent: 'shared-test-agent' }
    const { client, closeCalls } = fakeDaemonClient()
    rememberKeptProviderRelay(chatKey, {
      channel: providerRelayChannel(client),
      info,
      daemonInstance: 'd1'
    })

    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(false)
    // The shared agent runs on for other chats: deletion never closes it.
    expect(closeCalls).toEqual([])
  })
})
