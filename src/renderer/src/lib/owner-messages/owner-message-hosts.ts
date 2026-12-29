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
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { OWNER_MESSAGES_RUNTIME_CAPABILITY } from '#shared/owner-messages/owner-messages-runtime-capability'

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
// The status check's own timeout: no wait on a server outlasts one check of it.
const STATUS_CHECK_TIMEOUT_MS = 10_000
let webClientListing = false
let hosts: readonly OwnerMessageHost[] = [LOCAL_OWNER_MESSAGE_HOST]
let unreadable = NO_UNREADABLE
let listingSettled = true
const forcedStatusCheckAt = new Map<ExecutionHostId, number>()
const listeners = new Set<() => void>()

const sameHosts = (a: readonly OwnerMessageHost[], b: readonly OwnerMessageHost[]): boolean =>
  a.length === b.length &&
  a.every((host, index) => host.hostId === b[index].hostId && host.name === b[index].name)

function setOwnerMessageHosts(next: OwnerMessageHostListing, settled: boolean): void {
  for (const hostId of forcedStatusCheckAt.keys()) {
    if (!next.unreadable.some((host) => host.hostId === hostId)) {
      forcedStatusCheckAt.delete(hostId)
    }
  }
  const changed =
    settled !== listingSettled ||
    !sameHosts(next.hosts, hosts) ||
    !sameHosts(next.unreadable, unreadable)
  listingSettled = settled
  if (changed) {
    hosts = sameHosts(next.hosts, hosts) ? hosts : next.hosts
    unreadable = next.unreadable.length === 0 ? NO_UNREADABLE : next.unreadable
    listeners.forEach((listener) => listener())
  }
}

export function installOwnerMessageHostListing(webClient: boolean): () => void {
  webClientListing = webClient
  let sharedAnswered = false
  let stopped = false
  let timedOut = false
  const sync = (): void => {
    const state = useAppStore.getState()
    const environments = state.runtimeEnvironments ?? []
    setOwnerMessageHosts(
      computeOwnerMessageHosts(
        {
          runtimeEnvironments: environments,
          runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
          labelOverrides: getHostDisplayLabelOverrides(state.settings),
          sharedEnvironmentIds: listedSharedBotHostEnvironmentIds()
        },
        { webClient, sharedAnswered }
      ),
      timedOut ||
        (sharedAnswered &&
          state.runtimeEnvironmentCatalogSettled === true &&
          environments.every(({ id }) => {
            // An unchecked placeholder has not answered; a server held or refused at launch never will.
            const entry = state.runtimeStatusByEnvironmentId.get(id)
            return (
              entry !== undefined && (entry.checkedAt > 0 || isRuntimeHostContactRevoked(entry))
            )
          }))
    )
  }
  const settleTimer = setTimeout(() => {
    timedOut = true
    sync()
  }, STATUS_CHECK_TIMEOUT_MS)
  sync()
  void sharedBotHostsAnswered().then(() => {
    sharedAnswered = true
    if (!stopped) {
      sync()
    }
  })
  const stopShared = subscribeSharedBotHosts(sync)
  const stopStore = subscribeAppStoreKeys(
    [
      'runtimeEnvironments',
      'runtimeEnvironmentCatalogSettled',
      'runtimeStatusByEnvironmentId',
      'settings'
    ],
    sync
  )
  return () => {
    stopped = true
    clearTimeout(settleTimer)
    stopShared()
    stopStore()
    setOwnerMessageHosts({ hosts: [LOCAL_OWNER_MESSAGE_HOST], unreadable: [] }, true)
  }
}

export function isOwnerMessageWebClient(): boolean {
  return webClientListing
}

export function readOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return hosts
}

export function readUnreadableOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return unreadable
}

/** False until the server catalog, the shared-host list and every server's first status check answered, or one check's timeout passed. */
export function isOwnerMessageHostListingSettled(): boolean {
  return listingSettled
}

export function retryOwnerMessageHostListing(): void {
  relistSharedBotHosts()
  const now = Date.now()
  const { refreshRuntimeEnvironmentStatus } = useAppStore.getState()
  for (const host of unreadable) {
    const parsed = parseExecutionHostId(host.hostId)
    const last = forcedStatusCheckAt.get(host.hostId)
    if (
      parsed?.kind === 'runtime' &&
      (last === undefined || now - last >= STATUS_CHECK_TIMEOUT_MS)
    ) {
      forcedStatusCheckAt.set(host.hostId, now)
      void refreshRuntimeEnvironmentStatus(parsed.environmentId, undefined, { force: true })
    }
  }
}

export function subscribeOwnerMessageHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
