import { getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import { DaemonProtocolError } from '../../protocol/daemon-errors'
import { DaemonClient } from '../../transport/client/daemon-client'
import { providerRelayChannelBound } from '../../../provider-relay/provider-relay-channel'
import {
  writeRefused,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import {
  heldNewerDaemonGenerations,
  installNewerDaemonRelayingCheck,
  newerDaemonStopping
} from './daemon-newer-protocol-hold'

/**
 * What an older app may ask a newer daemon: the frozen relay set, so a chat it kept reattaches after
 * a downgrade. Never a spawn (new chats go to this build's own daemon) and never a terminal request.
 */
const NEWER_DAEMON_RELAY_REQUESTS: ReadonlySet<string> = new Set([
  'relayList',
  'relayAttach',
  'relayWrite',
  'relayAck',
  'relayAcks',
  'relayDetach',
  'relayClose'
])

/** Says hello at the newer daemon's own version, then refuses everything outside the relay set. */
class NewerDaemonRelayClient extends DaemonClient {
  constructor(
    options: ConstructorParameters<typeof DaemonClient>[0],
    private readonly protocol: number
  ) {
    super(options)
  }

  override request<T = unknown>(
    type: string,
    payload: unknown,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<T> {
    if (!NEWER_DAEMON_RELAY_REQUESTS.has(type)) {
      return Promise.reject(new DaemonProtocolError(`A newer daemon only relays chats: ${type}`))
    }
    if (type === 'relayAttach' && newerDaemonStopping(this.protocol)) {
      return Promise.reject(new DaemonProtocolError('A newer daemon is stopping'))
    }
    return super.request<T>(type, payload, timeoutMs, signal)
  }

  override notify(): boolean {
    return false
  }

  override notifyWithSettlement(): Promise<WriteSettlement> {
    return Promise.resolve(writeRefused('endpoint_disconnected'))
  }
}

type NewerGeneration = { client: NewerDaemonRelayClient; instance: string | null }

/** By protocol; bounded by the newer generations held at launch. */
const generations = new Map<number, NewerGeneration>()

function relayClient(runtimeDir: string, protocolVersion: number): NewerDaemonRelayClient {
  return new NewerDaemonRelayClient(
    {
      socketPath: getDaemonSocketPath(runtimeDir, protocolVersion),
      tokenPath: getDaemonTokenPath(runtimeDir, protocolVersion),
      protocolVersion
    },
    protocolVersion
  )
}

/** A census owns these temporary pairs, independently of any chat attached to the held start. */
export function newerDaemonRelayProbes(
  held: ReturnType<typeof heldNewerDaemonGenerations>
): DaemonClient[] {
  const { runtimeDir, protocols } = held
  return runtimeDir ? protocols.map((protocol) => relayClient(runtimeDir, protocol)) : []
}

// "Reopen terminals" must not stop a newer daemon while an agent this app attached reads through it.
installNewerDaemonRelayingCheck((protocolVersion) => {
  const client = generations.get(protocolVersion)?.client
  return client !== undefined && providerRelayChannelBound(client)
})

/**
 * A relay-only client per newer daemon still held; one stopped since is disconnected and dropped.
 * Connected only when a chat's run names it (the run gate connects it then), and kept until quit.
 */
export function newerDaemonRelayClients(): DaemonClient[] {
  const { runtimeDir, protocols, instances } = heldNewerDaemonGenerations()
  if (protocols.length === 0 && generations.size === 0) {
    return []
  }
  for (const [protocolVersion, generation] of generations) {
    if (!protocols.includes(protocolVersion)) {
      generation.client.disconnect()
      generations.delete(protocolVersion)
    }
  }
  for (const protocolVersion of runtimeDir ? protocols : []) {
    if (runtimeDir && !generations.has(protocolVersion)) {
      generations.set(protocolVersion, {
        client: relayClient(runtimeDir, protocolVersion),
        instance: instances.get(protocolVersion) ?? null
      })
    }
  }
  return [...generations.values()].map((generation) => generation.client)
}

/** This daemon start is a held newer generation's that this app couldn't connect to. */
export function newerDaemonUnreachable(instance: string): boolean {
  newerDaemonRelayClients()
  for (const generation of generations.values()) {
    if (generation.instance === instance) {
      return !generation.client.isConnected()
    }
  }
  return false
}

export function isNewerDaemonRelayClient(client: DaemonClient): boolean {
  return client instanceof NewerDaemonRelayClient
}

/** The daemon start a newer-daemon client's pid record named at launch; null for any other client. */
export function newerDaemonRelayClientInstance(client: DaemonClient): string | null {
  for (const generation of generations.values()) {
    if (generation.client === client) {
      return generation.instance
    }
  }
  return null
}
