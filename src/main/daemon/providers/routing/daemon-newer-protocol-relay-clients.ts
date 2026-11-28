import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { DaemonProtocolError } from '../../protocol/daemon-errors'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  writeRefused,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { heldNewerDaemonProtocols } from './daemon-newer-protocol-hold'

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
  override request<T = unknown>(
    type: string,
    payload: unknown,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<T> {
    if (!NEWER_DAEMON_RELAY_REQUESTS.has(type)) {
      return Promise.reject(new DaemonProtocolError(`A newer daemon only relays chats: ${type}`))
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
let runtimeDirOnce: string | null = null

/**
 * A relay-only client per newer daemon still held; one stopped since is disconnected and dropped.
 * Connected only when a chat's run names it (the run gate connects unanswered clients), so a newer
 * daemon no chat here uses stays free to retire.
 */
export function newerDaemonRelayClients(): DaemonClient[] {
  const held = heldNewerDaemonProtocols()
  if (held.length === 0 && generations.size === 0) {
    return []
  }
  for (const [protocolVersion, generation] of generations) {
    if (!held.includes(protocolVersion)) {
      generation.client.disconnect()
      generations.delete(protocolVersion)
    }
  }
  for (const protocolVersion of held) {
    if (!generations.has(protocolVersion)) {
      runtimeDirOnce ??= getDaemonRuntimeDir()
      generations.set(protocolVersion, {
        client: new NewerDaemonRelayClient({
          socketPath: getDaemonSocketPath(runtimeDirOnce, protocolVersion),
          tokenPath: getDaemonTokenPath(runtimeDirOnce, protocolVersion),
          protocolVersion
        }),
        instance:
          readDaemonPidRecord(getDaemonPidPath(runtimeDirOnce, protocolVersion))?.launchNonce ??
          null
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
