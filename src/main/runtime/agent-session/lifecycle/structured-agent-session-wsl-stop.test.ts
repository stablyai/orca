import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { AgentSessionAcquisitionRootExitObservedError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createRestTestRig,
  foundRestTestChat
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { WslProviderCloseProofs } from '../../../provider-process/wsl-provider-close-proof'
import { providerCloseWorkloadScope } from '../../../provider-process/provider-workload-exit'
import { settleStructuredAgentSessionWslStop } from './structured-agent-session-wsl-stop'

const relay: ProviderRelayInfo = {
  relayId: 'kept-relay',
  chatKey: 'saved-chat',
  agent: 'claude',
  pid: 100,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
}

function installDaemon(request: (method: string) => Promise<unknown>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the daemon transport is replaced.
  const daemon = {
    request,
    getDaemonIdentity: () => ({ launchNonce: 'daemon-start', providerRelay: true })
  } as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => daemon,
    all: async () => [daemon],
    appVersion: '0.0.0',
    idleStopMs: () => null
  })
}

afterEach(() => installProviderRelayRoute(null))

it('keeps refusing stop after a direct writer releases without descendant exit proof', async () => {
  const rig = await createRestTestRig()
  const directory = join(rig.root, 'provider-close')
  const readDistro = () => '4429f5cd-7db1-4534-8c4b-aa2d23e1c511:10'
  const proofs = new WslProviderCloseProofs(directory, readDistro)
  let treeExited = false
  rig.adapter.closeSession.mockImplementation(async () => {
    providerCloseWorkloadScope.getStore()?.(() => treeExited)
    throw new AgentSessionAcquisitionRootExitObservedError(new Error('descendant still live'))
  })
  setStructuredAgentSessionHost(rig.host)
  try {
    await foundRestTestChat(rig)
    expect(rig.host.chatSessionCount()).toBe(1)

    const settle = (claims = proofs) =>
      settleStructuredAgentSessionWslStop(undefined, () => true, 'runtime-1', claims)
    expect(await settle()).toBeNull()
    expect(rig.host.chatSessionCount()).toBe(0)
    expect(await settle()).toBeNull()
    setStructuredAgentSessionHost(null)
    expect(await settle(new WslProviderCloseProofs(directory, readDistro))).toBeNull()

    treeExited = true
    expect(await settle()).toBe(0)
    expect(await settle(new WslProviderCloseProofs(directory, readDistro))).toBe(0)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})

it.each(['daemon replaced', 'listing missing', 'unread output'] as const)(
  'leaves work in place when %s',
  async (reason) => {
    installDaemon(async (method) => {
      if (method !== 'relayList') {
        throw new Error('This run must remain untouched')
      }
      if (reason === 'listing missing') {
        throw new Error('Daemon did not answer')
      }
      return {
        daemonInstance: reason === 'daemon replaced' ? 'different-start' : 'daemon-start',
        relays: [{ ...relay, nextSeq: reason === 'unread output' ? 2 : 1 }]
      }
    })
    expect(await settleStructuredAgentSessionWslStop(undefined, () => true)).toBeNull()
  }
)

it('requires affirmative close proof even if that relay disappears from the final listing', async () => {
  let listed = true
  installDaemon(async (method) => {
    if (method === 'relayList') {
      return { daemonInstance: 'daemon-start', relays: listed ? [relay] : [] }
    }
    listed = false
    return {}
  })
  expect(await settleStructuredAgentSessionWslStop(undefined, () => true)).toBe(1)
})

it('stops admitting the remaining batch after its desktop disconnects', async () => {
  const controller = new AbortController()
  const relays = Array.from({ length: 100 }, (_, i) => ({ ...relay, relayId: `relay-${i}` }))
  let closes = 0
  installDaemon(async (method) => {
    if (method === 'relayList') {
      return { daemonInstance: 'daemon-start', relays }
    }
    closes += 1
    controller.abort()
    return { closed: true }
  })
  expect(await settleStructuredAgentSessionWslStop(controller.signal, () => true)).toBeNull()
  expect(closes).toBe(1)
})
