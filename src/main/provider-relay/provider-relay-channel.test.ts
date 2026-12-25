import { describe, expect, it } from 'vitest'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { ProviderRelayChannel, type ProviderRelaySink } from './provider-relay-channel'
import { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'

const RELAY = 'relay-1'
const POLICY: ProviderRelayDetachPolicy = { idleStopMs: null, markers: [] }

function emptyAttach(attachmentId?: string): ProviderRelayAttachResult {
  return {
    replayThroughSeq: 0,
    pending: [],
    maxClientRequestId: null,
    initializeResultSent: false,
    stderrTail: '',
    exit: null,
    ...(attachmentId === undefined ? {} : { attachmentId })
  }
}

type FakeIdentity = { pid: number; launchNonce: string } | null

function createChannelHarness(initialIdentity: FakeIdentity) {
  let identity: FakeIdentity = initialIdentity
  let onClosed: (explicit: boolean) => void = () => {}
  const connectedListeners = new DaemonClientListeners<() => void>()
  let nextConnected: (() => Promise<void>) | null = null
  const rpcCalls: { type: string; payload: unknown }[] = []

  const client = {
    connectedListeners,
    getDaemonIdentity: () => identity,
    getAuthenticatedConnectionGeneration: () => (identity ? 1 : null),
    ensureConnected: async () => {
      if (nextConnected) {
        const hook = nextConnected
        nextConnected = null
        await hook()
      }
    },
    onEvent: () => () => {},
    onConnectionClosed: (listener: (explicit: boolean) => void) => {
      onClosed = listener
      return () => {}
    },
    request: async (type: string, payload?: { attachmentId?: string }) => {
      rpcCalls.push({ type, payload })
      if (type === 'relayAttach') {
        return emptyAttach(payload?.attachmentId)
      }
      if (type === 'relayClose') {
        throw new Error('Relay not found')
      }
      return {}
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel uses only the DaemonClient members stubbed above.
  const channel = new ProviderRelayChannel(client as unknown as DaemonClient)

  const disconnect = (explicit: boolean): void => {
    identity = null
    onClosed(explicit)
  }

  const connect = (next: { pid: number; launchNonce: string }): void => {
    identity = next
    connectedListeners.eachIsolated((listener) => listener())
  }

  return {
    channel,
    rpcCalls,
    disconnect,
    connect,
    onEnsureConnected: (hook: () => Promise<void>) => {
      nextConnected = hook
    }
  }
}

describe('ProviderRelayChannel host replacement', () => {
  it('marks relays bound to an earlier daemon start as exited when a replacement daemon connects after an explicit disconnect', async () => {
    const { channel, rpcCalls, disconnect, connect } = createChannelHarness({
      pid: 10_001,
      launchNonce: 'daemon-1'
    })
    const child = new RelayedProviderChild({
      channel,
      relayId: RELAY,
      pid: 9_001,
      policy: () => POLICY
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    // Automatic daemon respawn disconnects explicitly before spawning the replacement daemon.
    disconnect(true)
    expect(managed.rootVerdict).toBe('live')
    expect(child.exited).toBeNull()
    expect(channel.isBound(RELAY)).toBe(true)

    // Once the replacement daemon completes hello with a new launchNonce, old relays are proven gone.
    connect({ pid: 10_002, launchNonce: 'daemon-2' })

    expect(child.exited).toEqual({ code: null, signal: null })
    expect(child.outcomeLost).toBe(true)
    await expect(managed.close()).resolves.toEqual({ root: 'exited', tree: 'exited' })
    expect(managed.rootVerdict).toBe('exited')
    expect(channel.isBound(RELAY)).toBe(false)
    expect(rpcCalls.filter((call) => call.type === 'relayClose')).toHaveLength(0)
  })

  it('keeps bound relays live when reconnecting to the same daemon start', async () => {
    const { channel, disconnect, connect } = createChannelHarness({
      pid: 10_001,
      launchNonce: 'daemon-1'
    })
    const child = new RelayedProviderChild({
      channel,
      relayId: RELAY,
      pid: 9_001,
      policy: () => POLICY
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    disconnect(true)
    connect({ pid: 10_001, launchNonce: 'daemon-1' })

    expect(managed.rootVerdict).toBe('live')
    expect(child.exited).toBeNull()
    expect(child.outcomeLost).toBeUndefined()
    expect(channel.isBound(RELAY)).toBe(true)
  })

  it('detects host replacement during implicit reattach even if the replacement daemon reuses the same PID', async () => {
    const { channel, rpcCalls, disconnect, connect, onEnsureConnected } = createChannelHarness({
      pid: 4_242,
      launchNonce: 'daemon-1'
    })
    const child = new RelayedProviderChild({
      channel,
      relayId: RELAY,
      pid: 9_002,
      policy: () => POLICY
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    const attachCallsBefore = rpcCalls.filter((call) => call.type === 'relayAttach').length
    onEnsureConnected(async () => {
      connect({ pid: 4_242, launchNonce: 'daemon-2' })
    })

    disconnect(false)
    await managed.exitPromise

    expect(managed.rootVerdict).toBe('exited')
    expect(child.outcomeLost).toBe(true)
    expect(rpcCalls.filter((call) => call.type === 'relayAttach')).toHaveLength(attachCallsBefore)
  })

  it('only notifies sinks bound to earlier daemon starts and unsubscribes Set-based connectedListeners on release', () => {
    let identity: FakeIdentity = { pid: 100, launchNonce: 'daemon-1' }
    const connectedListeners = new Set<() => void>()
    const client = {
      connectedListeners,
      getDaemonIdentity: () => identity,
      onEvent: () => () => {},
      onConnectionClosed: () => () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bind/release only use these DaemonClient members.
    const channel = new ProviderRelayChannel(client as unknown as DaemonClient)

    const events: string[] = []
    const makeSink = (label: string): ProviderRelaySink => ({
      line: () => {},
      exit: () => {},
      ackWanted: () => {},
      disconnected: () => {},
      hostStopped: () => {
        events.push(`hostStopped:${label}`)
        channel.release(label)
      },
      unbound: () => {}
    })

    const fireConnected = (): void => {
      const listeners = [...connectedListeners]
      for (const listener of listeners) {
        listener()
      }
    }

    channel.bind('relay-a', makeSink('relay-a'))
    expect(connectedListeners.size).toBe(1)

    identity = { pid: 200, launchNonce: 'daemon-2' }
    fireConnected()
    expect(events).toEqual(['hostStopped:relay-a'])
    expect(connectedListeners.size).toBe(0)

    // Bind a fresh relay on daemon-2; another hello from daemon-2 must not stop it.
    channel.bind('relay-b', makeSink('relay-b'))
    expect(connectedListeners.size).toBe(1)
    fireConnected()
    expect(events).toEqual(['hostStopped:relay-a'])

    // Moving to daemon-3 stops relay-b and cleans up the listener.
    identity = { pid: 300, launchNonce: 'daemon-3' }
    fireConnected()
    expect(events).toEqual(['hostStopped:relay-a', 'hostStopped:relay-b'])
    expect(connectedListeners.size).toBe(0)
  })
})
