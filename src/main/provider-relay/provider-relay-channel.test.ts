import { describe, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { ProviderRelayChannel } from './provider-relay-channel'
import { relayedManagedProcess } from './relayed-managed-process'
import { RelayedProviderChild } from './relayed-provider-child'

async function attachedRelay() {
  let identity: { pid: number; launchNonce: string } | null = { pid: 1, launchNonce: 'daemon-1' }
  const connectedListeners = new DaemonClientListeners<() => void>()
  const closedListeners = new DaemonClientListeners<(explicit: boolean) => void>()
  const client = {
    connectedListeners,
    getDaemonIdentity: () => identity,
    getAuthenticatedConnectionGeneration: () => (identity ? 1 : null),
    ensureConnected: () => new Promise<void>(() => {}),
    onEvent: () => () => {},
    onConnectionClosed: (listener: (explicit: boolean) => void) => closedListeners.add(listener),
    request: async (_type: string, payload: { attachmentId?: string }) => ({
      replayThroughSeq: 0,
      pending: [],
      maxClientRequestId: null,
      initializeResultSent: false,
      stderrTail: '',
      exit: null,
      attachmentId: payload.attachmentId
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the channel uses only the DaemonClient members stubbed above.
  const channel = new ProviderRelayChannel(client as unknown as DaemonClient)
  const child = new RelayedProviderChild({
    channel,
    relayId: 'relay-1',
    pid: 9_001,
    policy: () => ({ idleStopMs: null, markers: [] })
  })
  await child.start(0)
  return {
    child,
    managed: relayedManagedProcess(child),
    close: (explicit: boolean) => {
      identity = null
      closedListeners.each((listener) => listener(explicit))
    },
    hello: (launchNonce: string) => {
      identity = { pid: 1, launchNonce }
      connectedListeners.eachIsolated((listener) => listener())
    }
  }
}

describe('a relay after its daemon connection was closed on purpose', () => {
  it.each([
    ['attached', [true]],
    ['reattaching', [false, true]]
  ])('ends when a replacement daemon answers (%s)', async (_state, closes) => {
    const { child, managed, close, hello } = await attachedRelay()
    closes.forEach(close)
    expect(managed.rootVerdict).toBe('live')

    hello('daemon-2')

    expect(child.outcomeLost).toBe(true)
    await managed.exitPromise
    expect(managed.rootVerdict).toBe('exited')
  })

  it('stays live when the same daemon answers', async () => {
    const { child, managed, close, hello } = await attachedRelay()
    close(true)
    hello('daemon-1')

    expect(child.exited).toBeNull()
    expect(managed.rootVerdict).toBe('live')
  })
})
