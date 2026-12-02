import { afterEach, expect, it } from 'vitest'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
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
