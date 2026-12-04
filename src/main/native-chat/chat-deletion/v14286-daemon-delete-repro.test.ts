import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import {
  forgetListedProviderRelayChat,
  rememberKeptProviderRelay
} from '../../provider-relay/provider-relay-launch-inventory'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_SESSION as SESSION } from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { deleteOrcaChat } from './orca-chat-delete'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  forgetListedProviderRelayChat(SESSION)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** Simulates the surviving v1.4.286 daemon: relayClose stops & removes the relay and replies `{}`. */
function fakeV14286DaemonClient(info: ProviderRelayInfo): DaemonClient {
  const relays = new Map<string, ProviderRelayInfo>([[info.relayId, info]])
  const client = {
    getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce: 'v286' }),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
      if (type === 'relayClose' && payload?.relayId) {
        if (!relays.has(payload.relayId)) {
          throw new Error('Relay not found')
        }
        // Pre-#54375 daemon closes and removes the relay, then replies `{}`.
        relays.delete(payload.relayId)
        return {}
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel reads only these DaemonClient members.
  return client as unknown as DaemonClient
}

describe('deleting an unopened dedicated Codex chat against a v1.4.286 daemon', () => {
  it('succeeds on the first Delete when the surviving v1.4.286 daemon removes the relay and replies {}', async () => {
    rig = await createQueuedMessageTestRig()
    const { host } = rig
    // Make the Codex chat unopened in this app process (only listed as a kept dedicated relay).
    host.collaboratorsForTests().sessions.delete(SESSION)
    setStructuredAgentSessionHost(host)

    const info: ProviderRelayInfo = {
      relayId: 'r-v286-dedicated-1',
      chatKey: SESSION,
      agent: 'codex-app-server',
      pid: 9999,
      spawnedAtMs: 1,
      attached: false,
      exit: null,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0
    }
    const client = fakeV14286DaemonClient(info)
    rememberKeptProviderRelay(SESSION, { channel: providerRelayChannel(client), info })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [] },
      getOrchestrationDb: () => {
        throw new Error('no orchestration db in this test')
      }
    } as unknown as OrcaRuntimeService

    const firstAttempt = await deleteOrcaChat(runtime, SESSION)
    expect(firstAttempt).toEqual({ outcome: 'deleted' })
  })
})
