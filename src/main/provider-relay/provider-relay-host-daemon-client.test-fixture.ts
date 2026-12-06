import { PassThrough } from 'node:stream'
import { DaemonRequestTimeoutError } from '../daemon/protocol/daemon-errors'
import type { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'

/** The app's client for a real relay host: each request goes to the host's own method. */
export function createHostDaemonClient(
  host: ProviderRelayHost,
  clientId: string,
  instance: string
) {
  const eventListeners = new Set<(raw: unknown) => void>()
  const stream = new PassThrough()
  let buffer = ''
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) {
        continue
      }
      const parsed: unknown = JSON.parse(line)
      for (const listener of eventListeners) {
        listener(parsed)
      }
    }
  })
  const calls: string[] = []
  const listPayloads: (Record<string, unknown> | undefined)[] = []
  let activeInstance = instance
  let startedAtMs = 1
  let daemonPid = process.pid
  let loseSpawnReply = false
  let heldList: { chatKey: string; reached: () => void; until: Promise<void> } | null = null
  let omitCloseFlag = false
  let advertiseClosesFinished = true
  const raw = {
    socketPath: '',
    tokenPath: '',
    protocolVersion: 0,
    connectedListeners: new Set<() => void>(),
    isConnected: () => true,
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: daemonPid,
      startedAtMs,
      launchNonce: activeInstance
    }),
    onEvent: (listener: (raw: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: Record<string, unknown>) => {
      calls.push(type)
      switch (type) {
        case 'relaySpawn': {
          const spawned = await host.spawn(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes valid ProviderRelaySpawnSpec.
            payload?.spec as never,
            payload?.chatKey,
            payload?.policy,
            payload?.agent,
            payload?.keep
          )
          if (loseSpawnReply) {
            loseSpawnReply = false
            throw new DaemonRequestTimeoutError('relaySpawn timed out')
          }
          return 'relayId' in spawned ? { ...spawned, daemonInstance: activeInstance } : spawned
        }
        case 'relayAttach':
          return host.attach(
            clientId,
            { socket: stream },
            payload?.relayId,
            payload?.fromSeq,
            payload?.policy,
            payload?.kept
          )
        case 'relayWrite':
          host.write(clientId, payload?.relayId, payload?.data)
          return {}
        case 'probeProviderCwd':
          return { outcome: 'ok' }
        case 'relayAck':
          return host.ack(clientId, payload?.relayId, payload?.seq, payload?.keepFrom, payload)
        case 'relayAcks': {
          const acks = Array.isArray(payload?.acks) ? payload.acks : []
          return {
            results: acks.map((ack: Record<string, unknown>) =>
              host.ack(clientId, ack.relayId, ack.seq, ack.keepFrom, ack)
            )
          }
        }
        case 'relayClose': {
          const closed = await host.close(payload?.relayId, payload?.grace)
          return omitCloseFlag ? {} : { closed }
        }
        case 'relayDetach':
          await host.detach(clientId, payload?.relayId, payload?.policy)
          return {}
        case 'relayList': {
          listPayloads.push(payload)
          const held = heldList
          const chats = payload?.chatKeys
          if (held && Array.isArray(chats) && chats.includes(held.chatKey)) {
            heldList = null
            held.reached()
            await held.until
          }
          return {
            ...host.list(
              Array.isArray(payload?.relayIds) ? payload.relayIds : undefined,
              payload?.chatKeys
            ),
            daemonInstance: activeInstance,
            ...(advertiseClosesFinished ? { closesFinishedRelays: true as const } : {})
          }
        }
        default:
          return {}
      }
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test implements the DaemonClient surface used by ProviderRelayChannel.
    client: raw as unknown as DaemonClient,
    calls,
    listPayloads,
    setInstance: (next: string) => {
      activeInstance = next
    },
    /** The start time the daemon reports for itself, as a run records it. */
    setStartedAtMs: (next: number) => {
      startedAtMs = next
    },
    /** The daemon process the client reaches, and the socket and token it reaches it by. */
    setDaemonProcess: (next: {
      pid: number
      socketPath: string
      tokenPath: string
      protocolVersion: number
    }) => {
      daemonPid = next.pid
      raw.socketPath = next.socketPath
      raw.tokenPath = next.tokenPath
      raw.protocolVersion = next.protocolVersion
    },
    /**
     * The daemon answers its next listing of `chatKey`'s relays only once `answer` is called;
     * `reached` settles when that listing arrived.
     */
    holdNextChatListOf: (chatKey: string): { answer: () => void; reached: Promise<void> } => {
      const until = Promise.withResolvers<void>()
      const reached = Promise.withResolvers<void>()
      heldList = { chatKey, reached: reached.resolve, until: until.promise }
      return { answer: until.resolve, reached: reached.promise }
    },
    /** The daemon starts the next spawn's agent, and its reply never arrives. */
    loseNextSpawnReply: () => {
      loseSpawnReply = true
    },
    setOmitCloseFlag: (omit: boolean) => {
      omitCloseFlag = omit
    },
    setAdvertiseClosesFinished: (advertise: boolean) => {
      advertiseClosesFinished = advertise
    }
  }
}
