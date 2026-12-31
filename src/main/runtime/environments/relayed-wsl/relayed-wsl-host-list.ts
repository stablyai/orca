// The WSL hosts each paired machine relays this client to, from its own `mobileRelay.hosts.list`.
import {
  getPreferredPairedRuntimeConnection,
  isEphemeralVmRuntimeEnvironment,
  isWslHostRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RelayedWslHostMachine } from '#shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostsFrom } from '#shared/remote-runtime/relay/relayed-wsl-host-rows'
import {
  beginRelayedWslHostListRead,
  relayedWslHostConnection,
  relistRelayedWslHostsOnNextReady
} from './relayed-wsl-host-connection'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { relayedWslHostRefusal, relayedWslMachineOffline } from './relayed-wsl-host-calls'
import {
  forgetRelayedWslHostIdleMarksExcept,
  noteRelayedWslHostsListed
} from './relayed-wsl-host-idle-marks'

const LIST_TIMEOUT_MS = 10_000

/** Ask only the requested machine, or all verified machines for a full refresh. A failed or
 *  offline machine answers null so the window keeps what it last read there. */
export async function listRelayedWslHosts(
  userDataPath: string,
  onlyMachineId?: string
): Promise<RelayedWslHostMachine[]> {
  const environments = await listEnvironments(userDataPath)
  forgetRelayedWslHostIdleMarksExcept(new Set(environments.map((environment) => environment.id)))
  return await Promise.all(
    environments.flatMap((environment) => {
      const pairedEnvironmentId = environment.id
      if (onlyMachineId !== undefined && pairedEnvironmentId !== onlyMachineId) {
        return []
      }
      if (relayedWslHostRefusal(pairedEnvironmentId) !== null) {
        // A local WSL host or recipe VM never relays WSL hosts; an offline SSH-managed machine does.
        return !isWslHostRuntimeEnvironment(environment) &&
          !isEphemeralVmRuntimeEnvironment(environment) &&
          relayedWslMachineOffline(pairedEnvironmentId)
          ? [Promise.resolve({ pairedEnvironmentId, hosts: null })]
          : []
      }
      // Only Windows runs WSL. Asking another platform would keep a second socket open to it.
      const platform =
        getRuntimeEnvironmentStatusSnapshot(pairedEnvironmentId)?.status?.hostPlatform
      if (platform && platform !== 'win32') {
        return [Promise.resolve({ pairedEnvironmentId, hosts: [] })]
      }
      return [
        (async (): Promise<RelayedWslHostMachine> => {
          const endRead = beginRelayedWslHostListRead(pairedEnvironmentId)
          try {
            const response = await relayedWslHostConnection(
              pairedEnvironmentId,
              getPreferredPairedRuntimeConnection(environment)
            ).request(MOBILE_RELAY_HOSTS_LIST_METHOD, undefined, LIST_TIMEOUT_MS)
            if (response.ok) {
              const hosts = relayedWslHostsFrom(environment, response.result)
              noteRelayedWslHostsListed(pairedEnvironmentId, hosts)
              return { pairedEnvironmentId, hosts }
            }
          } catch {
            // Falls through: kept, and read again on the machine's next ready socket.
          } finally {
            endRead()
          }
          relistRelayedWslHostsOnNextReady(pairedEnvironmentId)
          return { pairedEnvironmentId, hosts: null }
        })()
      ]
    })
  )
}
