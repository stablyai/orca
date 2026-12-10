// The WSL hosts each paired machine relays this client to, from its own `mobileRelay.hosts.list`.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostConnection } from './relayed-wsl-host-connection'
import { relayedWslHostRefusal } from './relayed-wsl-host-calls'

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

/** Every paired machine that vouched for relaying this client is asked; one that fails says so. */
export async function listRelayedWslHosts(userDataPath: string): Promise<RelayedWslHostMachine[]> {
  const environments = (await listEnvironments(userDataPath)).filter(
    (environment) => relayedWslHostRefusal(environment.id) === null
  )
  return await Promise.all(
    environments.map(async (environment) => {
      const pairedEnvironmentId = environment.id
      try {
        const response = await relayedWslHostConnection(
          environment.id,
          getPreferredPairedRuntimeConnection(environment)
        ).request(MOBILE_RELAY_HOSTS_LIST_METHOD, undefined, LIST_TIMEOUT_MS)
        const hosts = response.ok ? relayedWslHostsFrom(environment, response.result) : null
        return { pairedEnvironmentId, hosts }
      } catch {
        return { pairedEnvironmentId, hosts: null }
      }
    })
  )
}
