import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  listedSharedBotHostEnvironmentIds,
  relistSharedBotHosts,
  sharedBotHostsAnswered,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { catalogServerCapabilities } from '@/lib/catalog-server-capability'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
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
  /** Shared agents' hosts; null while main has not said which they are. */
  sharedEnvironmentIds: readonly string[] | null
}

export type OwnerMessageHostListing = {
  hosts: OwnerMessageHost[]
  unreadable: OwnerMessageHost[]
}

export const LOCAL_OWNER_MESSAGE_HOST: OwnerMessageHost = {
  hostId: LOCAL_EXECUTION_HOST_ID,
  target: botHostTarget(LOCAL_EXECUTION_HOST_ID),
  name: null
}

/**
 * This app's runtime (except in a paired web window), then each owner's server that is connected and serves
 * agent messages. A shared agent's host answers as a teammate's device, so it is never read. Unreadable: a
 * server checked and not verified, and every server that may serve them while the shared hosts are unknown.
 */
export function computeOwnerMessageHosts(
  input: OwnerMessageHostsInput,
  { webClient, sharedAnswered }: { webClient: boolean; sharedAnswered: boolean }
): OwnerMessageHostListing {
  const listing: OwnerMessageHostListing = {
    hosts: webClient ? [] : [LOCAL_OWNER_MESSAGE_HOST],
    unreadable: []
  }
  const shared = input.sharedEnvironmentIds
  const servers = catalogServerCapabilities(
    input.runtimeEnvironments,
    input.runtimeStatusByEnvironmentId,
    OWNER_MESSAGES_RUNTIME_CAPABILITY
  )
  for (const { environment, hostId, serves } of servers) {
    const host = {
      hostId,
      target: botHostTarget(hostId),
      name: input.labelOverrides?.get(hostId) ?? environment.name
    }
    const entry = input.runtimeStatusByEnvironmentId.get(environment.id)
    const answered = lastVerifiedRuntimeStatus(entry)
    const unverified =
      Boolean(entry?.snapshot?.checkedAt && entry.snapshot.verification !== 'verified') &&
      (!answered || (answered.capabilities?.includes(OWNER_MESSAGES_RUNTIME_CAPABILITY) ?? false))
    if (!shared) {
      if (sharedAnswered && (serves || unverified)) {
        listing.unreadable.push(host)
      }
    } else if (shared.includes(environment.id)) {
      continue
    } else if (serves) {
      listing.hosts.push(host)
    } else if (serves === null && unverified) {
      listing.unreadable.push(host)
    }
  }
  return listing
}

const NO_UNREADABLE: readonly OwnerMessageHost[] = []
let hosts: readonly OwnerMessageHost[] = [LOCAL_OWNER_MESSAGE_HOST]
let unreadable = NO_UNREADABLE
const listeners = new Set<() => void>()

const sameHosts = (a: readonly OwnerMessageHost[], b: readonly OwnerMessageHost[]): boolean =>
  a.length === b.length &&
  a.every((host, index) => host.hostId === b[index].hostId && host.name === b[index].name)

function setOwnerMessageHosts(next: OwnerMessageHostListing): void {
  const changed = !sameHosts(next.hosts, hosts) || !sameHosts(next.unreadable, unreadable)
  if (changed) {
    hosts = sameHosts(next.hosts, hosts) ? hosts : next.hosts
    unreadable = next.unreadable.length === 0 ? NO_UNREADABLE : next.unreadable
    listeners.forEach((listener) => listener())
  }
}

/** Keeps the hosts in step with the server catalog, each server's status, its label and the shared hosts. */
export function installOwnerMessageHostListing(webClient: boolean): () => void {
  let sharedAnswered = false
  let stopped = false
  const sync = (): void => {
    const state = useAppStore.getState()
    setOwnerMessageHosts(
      computeOwnerMessageHosts(
        {
          runtimeEnvironments: state.runtimeEnvironments ?? [],
          runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
          labelOverrides: getHostDisplayLabelOverrides(state.settings),
          sharedEnvironmentIds: listedSharedBotHostEnvironmentIds()
        },
        { webClient, sharedAnswered }
      )
    )
  }
  sync()
  void sharedBotHostsAnswered().then(() => {
    sharedAnswered = true
    if (!stopped) {
      sync()
    }
  })
  const stopShared = subscribeSharedBotHosts(sync)
  const stopStore = subscribeAppStoreKeys(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId', 'settings'],
    sync
  )
  return () => {
    stopped = true
    stopShared()
    stopStore()
    setOwnerMessageHosts({ hosts: [LOCAL_OWNER_MESSAGE_HOST], unreadable: [] })
  }
}

export function readOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return hosts
}

export function readUnreadableOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return unreadable
}

/** Asks main again which hosts are shared agents', and checks each unreadable server again. */
export function retryOwnerMessageHostListing(): void {
  relistSharedBotHosts()
  const { refreshRuntimeEnvironmentStatus } = useAppStore.getState()
  for (const host of unreadable) {
    const parsed = parseExecutionHostId(host.hostId)
    if (parsed?.kind === 'runtime') {
      void refreshRuntimeEnvironmentStatus(parsed.environmentId, undefined, { force: true })
    }
  }
}

export function subscribeOwnerMessageHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
