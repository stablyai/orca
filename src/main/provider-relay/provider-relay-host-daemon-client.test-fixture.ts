import { PassThrough } from 'node:stream'
import {
  DaemonConnectionLostError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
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
  /** The command line of each agent the daemon was asked to start, oldest first. */
  const spawnCommands: string[][] = []
  const listPayloads: (Record<string, unknown> | undefined)[] = []
  let activeInstance = instance
  let startedAtMs = 1
  let daemonPid = process.pid
  let identityLost = false
  let dropAtNextSpawn = false
  let loseSpawnReply: 'registered' | 'registers-later' | null = null
  let lostSpawn: (() => Promise<unknown>) | null = null
  let heldList: { chatKey: string; reached: () => void; until: Promise<void> } | null = null
  let omitCloseFlag = false
  let chatListing: 'answered' | 'unanswered' | { as: string } = 'answered'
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
    getDaemonIdentity: () =>
      identityLost
        ? null
        : {
            providerRelay: true,
            providerRelayKeep: true,
            pid: daemonPid,
            startedAtMs,
            launchNonce: activeInstance
          },
    onEvent: (listener: (raw: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: Record<string, unknown>) => {
      if (type === 'relaySpawn' && dropAtNextSpawn) {
        dropAtNextSpawn = false
        identityLost = true
        throw new DaemonConnectionLostError('Not connected')
      }
      calls.push(type)
      switch (type) {
        case 'relaySpawn': {
          const asked: { command?: unknown; args?: unknown } = payload?.spec ?? {}
          spawnCommands.push(
            [asked.command, ...(Array.isArray(asked.args) ? asked.args : [])].map(String)
          )
          const spawn = () =>
            host.spawn(
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes valid ProviderRelaySpawnSpec.
              payload?.spec as never,
              payload?.chatKey,
              payload?.policy,
              payload?.agent,
              payload?.keep
            )
          const lose = loseSpawnReply
          loseSpawnReply = null
          if (lose === 'registers-later') {
            lostSpawn = spawn
            throw new DaemonRequestTimeoutError('relaySpawn timed out')
          }
          const spawned = await spawn()
          if (lose) {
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
          if (Array.isArray(chats) && chatListing === 'unanswered') {
            throw new DaemonRequestTimeoutError('relayList timed out')
          }
          return {
            ...host.list(
              Array.isArray(payload?.relayIds) ? payload.relayIds : undefined,
              payload?.chatKeys
            ),
            daemonInstance:
              Array.isArray(chats) && typeof chatListing === 'object'
                ? chatListing.as
                : activeInstance,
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
    spawnCommands,
    listPayloads,
    setInstance: (next: string) => {
      activeInstance = next
    },
    /** The client has no authenticated daemon behind it any more. */
    setIdentityLost: (lost: boolean) => {
      identityLost = lost
    },
    /** The connection is gone when the next spawn is due: that request is never sent. */
    dropConnectionAtNextSpawn: () => {
      dropAtNextSpawn = true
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
    /** How the daemon answers a listing of chats: not at all, or under another start's name. */
    setChatListing: (next: 'answered' | 'unanswered' | { as: string }) => {
      chatListing = next
    },
    /**
     * The next spawn's reply never arrives. The daemon starts its agent at once, or with
     * `registersLater` only when `registerLostSpawn` is called: a slow daemon still serving a
     * request its app gave up on.
     */
    loseNextSpawnReply: (registersLater = false) => {
      loseSpawnReply = registersLater ? 'registers-later' : 'registered'
    },
    registerLostSpawn: async (): Promise<void> => {
      const spawn = lostSpawn
      lostSpawn = null
      if (!spawn) {
        throw new Error('no spawn lost its reply')
      }
      await spawn()
    },
    setOmitCloseFlag: (omit: boolean) => {
      omitCloseFlag = omit
    },
    setAdvertiseClosesFinished: (advertise: boolean) => {
      advertiseClosesFinished = advertise
    }
  }
}
