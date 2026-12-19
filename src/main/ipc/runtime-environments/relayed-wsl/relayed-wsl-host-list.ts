// The WSL hosts each paired machine relays this client to, from its own `mobileRelay.hosts.list`.
import {
  getPreferredPairedRuntimeConnection,
  isRepairableWithAccessLink
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RelayedWslHostMachine } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostsFrom } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-rows'
import { knownHostInstallationId } from '../../../runtime/hosts/platform-probe/host-descriptor'
import {
  beginRelayedWslHostListRead,
  relayedWslHostConnection,
  relistRelayedWslHostsOnNextReady
} from './relayed-wsl-host-connection'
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
        return isRepairableWithAccessLink(environment) &&
          relayedWslMachineOffline(pairedEnvironmentId)
          ? [Promise.resolve({ pairedEnvironmentId, hosts: null })]
          : []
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
              const hosts = relayedWslHostsFrom(environment, response.result, {
                includePairedServers: true,
                ownInstallationId: knownHostInstallationId(userDataPath)
              })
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
