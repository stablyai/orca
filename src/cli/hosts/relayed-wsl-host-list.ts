// `orca host list --include-wsl`'s relayed WSL hosts: each paired machine's own `mobileRelay.hosts.list`, the
// catalog the desktop window reads. It reports a stopped distro as stopped and never names one in
// `executionHost`, so listing reaches no WSL host and never wakes one.
import { isHostPlatform } from '../../shared/execution-host/host-platform-label'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { relayedWslHostsFrom } from '../../shared/remote-runtime/relay/relayed-wsl-host-rows'
import type { RelayedWslHostView } from '../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { assertMachineRelays, isMachineWithoutRelay } from '../runtime/connection/relayed-wsl-route'

// Short, and all machines at once: an offline one must not hold up the list for long.
export const RELAYED_WSL_LIST_TIMEOUT_MS = 3_000

export type RelayedWslHostListEntry = {
  kind: 'wsl'
  name: string
  id: string
  selector: string
  platform: 'linux'
  server: string
  state: 'ready' | 'idle' | 'stopped' | 'needs-update' | 'unavailable'
}

export type RelayedWslListDeps = {
  resolveConnection: (environmentId: string) => Promise<PairedRuntimeConnection | null>
  sendWithStatusPreflight: <TResult>(
    connection: PairedRuntimeConnection,
    method: string,
    params: unknown,
    timeoutMs: number,
    validateStatus: (response: RuntimeRpcResponse<RuntimeStatus>) => void
  ) => Promise<RuntimeRpcResponse<TResult>>
}

/** Only an Orca desktop relays its WSL hosts: a recipe VM or a server Orca deployed (over SSH or into
 *  WSL) never does, so it is not asked, and its being offline says nothing about WSL hosts. */
export function couldRelayWslHosts(environment: {
  source?: string
  orcadDeployment?: unknown
}): boolean {
  return environment.source !== 'ephemeral-vm' && environment.orcadDeployment === undefined
}

/** `unknown` names each machine that relays but whose list could not be read now. */
export async function listRelayedWslHostEntries(
  environments: readonly { id: string; name: string }[],
  deps: RelayedWslListDeps
) {
  const platforms = new Map<string, NodeJS.Platform>()
  const answers = await Promise.all(
    environments.map(async (environment) => {
      try {
        const connection = await deps.resolveConnection(environment.id)
        if (!connection) {
          return []
        }
        const response = await deps.sendWithStatusPreflight<unknown>(
          connection,
          MOBILE_RELAY_HOSTS_LIST_METHOD,
          undefined,
          RELAYED_WSL_LIST_TIMEOUT_MS,
          (status) => {
            if (status.ok && isHostPlatform(status.result.hostPlatform)) {
              platforms.set(environment.id, status.result.hostPlatform)
            }
            assertMachineRelays(status, environment.name)
          }
        )
        return response.ok ? relayedWslHostsFrom(environment, response.result).map(toEntry) : null
      } catch (error) {
        // A machine that answered without the relay has no WSL hosts to offer this client.
        return isMachineWithoutRelay(error) ? [] : null
      }
    })
  )
  return {
    platforms,
    hosts: answers.flatMap((answer) => answer ?? []),
    unknown: environments.flatMap((environment, index) =>
      answers[index] === null ? [environment.name] : []
    )
  }
}

function toEntry(view: RelayedWslHostView): RelayedWslHostListEntry {
  return {
    kind: 'wsl',
    name: `${view.distro} on ${view.pairedName}`,
    id: view.environmentId,
    selector: `--environment ${quoteCliCommandArgument(view.environmentId)}`,
    platform: 'linux',
    server: view.pairedName,
    // Idle before relay: its machine lists a host it stopped idle as unrelayable (nothing answers
    // until it wakes), yet it sleeps on purpose and a command that names it wakes it.
    state: view.needsUpdate
      ? 'needs-update'
      : view.stopped
        ? 'stopped'
        : view.idle
          ? 'idle'
          : view.relay !== 'ready'
            ? 'unavailable'
            : 'ready'
  }
}
