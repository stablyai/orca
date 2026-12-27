// Which computers' agent messages Activity reads: this app's own runtime, and each of the owner's own paired
// servers (SSH or network) that is connected and serves them. A teammate's or shared agent's host is never one.
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  listedSharedBotHostEnvironmentIds,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { catalogServerCapabilities } from '@/lib/catalog-server-capability'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { OWNER_MESSAGES_RUNTIME_CAPABILITY } from '#shared/owner-messages/owner-messages-runtime-capability'

/** A computer whose agent messages Activity reads; `name` is null for this app's own. */
export type OwnerMessageHost = {
  hostId: ExecutionHostId
  target: RuntimeClientTarget
  name: string | null
}

export type OwnerMessageHostsInput = {
  runtimeEnvironments: readonly Pick<
    NonNullable<AppState['runtimeEnvironments']>[number],
    'id' | 'name'
  >[]
  runtimeStatusByEnvironmentId: RuntimeStatuses
  labelOverrides?: ReadonlyMap<ExecutionHostId, string>
}

export const LOCAL_OWNER_MESSAGE_HOST: OwnerMessageHost = {
  hostId: LOCAL_EXECUTION_HOST_ID,
  target: botHostTarget(LOCAL_EXECUTION_HOST_ID),
  name: null
}

/**
 * This app's runtime first, then each catalogued server that is connected and serves agent messages; one that
 * doesn't is skipped without a word. A paired web window lists its servers only, under the host id the bot
 * catalog keys them by; elsewhere this computer is alone until main has listed the shared agents' hosts.
 */
export function computeOwnerMessageHosts(
  input: OwnerMessageHostsInput,
  { webClient }: { webClient: boolean }
): OwnerMessageHost[] {
  const hosts = webClient ? [] : [LOCAL_OWNER_MESSAGE_HOST]
  // Until main has said which hosts are shared agents' (or if it could not), any server may be a teammate's.
  const shared = listedSharedBotHostEnvironmentIds()
  if (!shared) {
    return hosts
  }
  const servers = catalogServerCapabilities(
    input.runtimeEnvironments,
    input.runtimeStatusByEnvironmentId,
    OWNER_MESSAGES_RUNTIME_CAPABILITY
  )
  for (const { environment, hostId, serves } of servers) {
    // A shared agent's host answers as a teammate's device: never the owner's own messages.
    if (serves && !shared.includes(environment.id)) {
      hosts.push({
        hostId,
        target: botHostTarget(hostId),
        name: input.labelOverrides?.get(hostId) ?? environment.name
      })
    }
  }
  return hosts
}

let hosts: readonly OwnerMessageHost[] = [LOCAL_OWNER_MESSAGE_HOST]
const listeners = new Set<() => void>()

// Readers act on a change of host or name only, so an unchanged list keeps its identity.
function setOwnerMessageHosts(next: readonly OwnerMessageHost[]): void {
  const same =
    next.length === hosts.length &&
    next.every(
      (host, index) => host.hostId === hosts[index].hostId && host.name === hosts[index].name
    )
  if (!same) {
    hosts = next
    listeners.forEach((listener) => listener())
  }
}

/** Keeps the hosts in step with the server catalog, each server's status, its label and the shared hosts. */
export function installOwnerMessageHostListing(webClient: boolean): () => void {
  const sync = (): void => {
    const state = useAppStore.getState()
    setOwnerMessageHosts(
      computeOwnerMessageHosts(
        {
          runtimeEnvironments: state.runtimeEnvironments ?? [],
          runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
          labelOverrides: getHostDisplayLabelOverrides(state.settings)
        },
        { webClient }
      )
    )
  }
  sync()
  // A share arriving or ending, or main's first answer (even "no sharing"), re-checks every server.
  const stopShared = subscribeSharedBotHosts(sync)
  const stopStore = subscribeAppStoreKeys(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId', 'settings'],
    sync
  )
  return () => {
    stopShared()
    stopStore()
    setOwnerMessageHosts([LOCAL_OWNER_MESSAGE_HOST])
  }
}

export function readOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return hosts
}

export function subscribeOwnerMessageHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
