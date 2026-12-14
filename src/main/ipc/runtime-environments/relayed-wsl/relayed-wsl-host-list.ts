// The WSL hosts each paired machine relays this client to, from its own `mobileRelay.hosts.list`.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getPreferredPairedRuntimeConnection,
  isRepairableWithAccessLink
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  beginRelayedWslHostListRead,
  relayedWslHostConnection,
  relistRelayedWslHostsOnNextReady
} from './relayed-wsl-host-connection'
import { relayedWslHostRefusal, relayedWslMachineOffline } from './relayed-wsl-host-calls'

const LIST_TIMEOUT_MS = 10_000

// The paired machine's answer is untrusted: only well-formed WSL rows are kept, the rest dropped.
const RelayHostRowSchema = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1).max(1024),
    label: z.string().max(512),
    relay: z.enum(['ready', 'update-needed', 'unavailable']),
    stoppedOnDesktop: z.literal(true).optional(),
    wsl: z
      .object({
        distro: z.string().min(1).max(255),
        clientsNeedUpdate: z.literal(true).optional(),
        idle: z.literal(true).optional()
      })
      .optional()
  })
)
const RelayHostsListSchema = lazyZodSchema(() => z.object({ hosts: z.array(z.unknown()) }))

/** The rows one paired machine's answer names as its own WSL hosts. */
export function relayedWslHostsFrom(
  paired: { id: string; name: string },
  result: unknown
): RelayedWslHostView[] {
  const hosts = RelayHostsListSchema.safeParse(result).data?.hosts ?? []
  return hosts.flatMap((raw) => {
    const row = RelayHostRowSchema.safeParse(raw).data
    const host = parseExecutionHostId(row?.hostId)
    if (!row?.wsl || host?.kind !== 'runtime') {
      return []
    }
    return [
      {
        environmentId: toRelayedWslHostEnvironmentId({
          pairedEnvironmentId: paired.id,
          hostEnvironmentId: host.environmentId
        }),
        pairedEnvironmentId: paired.id,
        pairedName: paired.name,
        label: row.label,
        distro: row.wsl.distro,
        relay: row.relay,
        ...(row.stoppedOnDesktop ? { stopped: true as const } : {}),
        ...(row.wsl.clientsNeedUpdate ? { needsUpdate: true as const } : {}),
        ...(row.wsl.idle ? { idle: true as const } : {})
      }
    ]
  })
}

/** Ask only the requested machine, or all verified machines for a full refresh. A failed or
 *  offline machine answers null so the window keeps what it last read there. */
export async function listRelayedWslHosts(
  userDataPath: string,
  onlyMachineId?: string
): Promise<RelayedWslHostMachine[]> {
  const environments = await listEnvironments(userDataPath)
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
              return {
                pairedEnvironmentId,
                hosts: relayedWslHostsFrom(environment, response.result)
              }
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
