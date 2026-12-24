import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { ConnectedDaemonClient } from './daemon-client-connections'
import { answerShutdownIfIdle } from './daemon-shutdown-requests'

it.each(['control pair', 'stream'] as const)(
  'does not retire a daemon after the requesting %s is replaced during relay closure',
  async (replacement) => {
    const clientId = 'client'
    const client: ConnectedDaemonClient = {
      clientId,
      controlSocket: new Socket(),
      streamSocket: new Socket(),
      authenticatedPairEstablished: true
    }
    let connected = client
    const closureStarted = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<boolean>()
    const retireAfterIdleReply = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture implements the shutdown handler's narrow connection, session, and relay reads.
    const options = {
      connections: { get: () => connected, size: 1, hasOnlyTransportsFor: () => true },
      admission: { inFlight: 0 },
      host: { listSessions: () => [] },
      relays: {
        list: () => ({ relays: [{ relayId: 'relay' }] }),
        close: () => {
          closureStarted.resolve()
          return closed.promise
        },
        idle: () => true
      },
      lifecycle: { retireAfterIdleReply }
    } as unknown as Parameters<typeof answerShutdownIfIdle>[0]

    const decision = answerShutdownIfIdle(options, clientId, {
      id: 'request',
      type: 'shutdownIfIdle',
      payload: { stopProviderRelays: true }
    })
    await closureStarted.promise
    if (replacement === 'control pair') {
      connected = { ...client, controlSocket: new Socket(), streamSocket: new Socket() }
    } else {
      client.streamSocket = new Socket()
    }
    closed.resolve(true)
    await expect(decision).resolves.toEqual({ retiring: false })
    expect(retireAfterIdleReply).not.toHaveBeenCalled()
  }
)
