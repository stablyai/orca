// Which computers' agent messages Activity reads: this app's own runtime, and each of the owner's own paired
// servers (SSH or network) that is connected and serves them. A teammate's or shared agent's host is never one.
// A server whose messages can't be read now is named as such, so its messages never vanish without a word.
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
}

/** The hosts to read, and the owner's servers that can't be read now. */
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
 * This app's runtime first, then each catalogued server that is connected and serves agent messages; one that
 * answers without them is skipped without a word. A paired web window lists its servers only, under the host
 * id the bot catalog keys them by; elsewhere this computer is alone until main has listed the shared agents'
 * hosts. Unreadable: a server checked and not verified, and once main's first answer failed, every server that may
 * serve them, since none can be told from a teammate's.
 */
export function computeOwnerMessageHosts(
  input: OwnerMessageHostsInput,
  { webClient, sharedAnswered }: { webClient: boolean; sharedAnswered: boolean }
): OwnerMessageHostListing {
  const listing: OwnerMessageHostListing = {
    hosts: webClient ? [] : [LOCAL_OWNER_MESSAGE_HOST],
    unreadable: []
  }
  const shared = listedSharedBotHostEnvironmentIds()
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
    // Checked and not verified: no connection, or a connected server whose status check keeps failing.
    // One whose last answer listed no agent messages has none to miss.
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
      // A shared agent's host answers as a teammate's device: never the owner's own messages.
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

// Readers act on a change of host or name only, so an unchanged list keeps its identity.
function setOwnerMessageHosts(next: OwnerMessageHostListing): void {
  const changed = !sameHosts(next.hosts, hosts) || !sameHosts(next.unreadable, unreadable)
  if (changed) {
    hosts = sameHosts(next.hosts, hosts) ? hosts : next.hosts
    unreadable = next.unreadable.length === 0 ? NO_UNREADABLE : next.unreadable
    listeners.forEach((listener) => listener())
  }
}

const RELIST_SHARED_HOSTS_MS = 10_000

/** Keeps the hosts in step with the server catalog, each server's status, its label and the shared hosts. */
export function installOwnerMessageHostListing(webClient: boolean): () => void {
  let sharedAnswered = false
  let stopped = false
  let relistTimer: ReturnType<typeof setTimeout> | undefined
  const sync = (): void => {
    const state = useAppStore.getState()
    setOwnerMessageHosts(
      computeOwnerMessageHosts(
        {
          runtimeEnvironments: state.runtimeEnvironments ?? [],
          runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
          labelOverrides: getHostDisplayLabelOverrides(state.settings)
        },
        { webClient, sharedAnswered }
      )
    )
    // Main's first answer failed: ask it again until it says which hosts are shared agents'.
    if (sharedAnswered && !stopped && !relistTimer && !listedSharedBotHostEnvironmentIds()) {
      relistTimer = setTimeout(() => {
        relistTimer = undefined
        relistSharedBotHosts()
        sync()
      }, RELIST_SHARED_HOSTS_MS)
    }
  }
  sync()
  void sharedBotHostsAnswered().then(() => {
    sharedAnswered = true
    if (!stopped) {
      sync()
    }
  })
  // A share arriving or ending, or main's first answer (even "no sharing"), re-checks every server.
  const stopShared = subscribeSharedBotHosts(sync)
  const stopStore = subscribeAppStoreKeys(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId', 'settings'],
    sync
  )
  return () => {
    stopped = true
    clearTimeout(relistTimer)
    stopShared()
    stopStore()
    setOwnerMessageHosts({ hosts: [LOCAL_OWNER_MESSAGE_HOST], unreadable: [] })
  }
}

export function readOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return hosts
}

/** The owner's servers whose messages can't be read now. */
export function readUnreadableOwnerMessageHosts(): readonly OwnerMessageHost[] {
  return unreadable
}

/** Asks main again which hosts are shared agents', and checks each unreadable server again. */
export function retryOwnerMessageHostListing(): void {
  relistSharedBotHosts()
  const { refreshRuntimeEnvironmentStatus } = useAppStore.getState()
  for (const host of unreadable) {
    const parsed = parseExecutionHostId(host.hostId)
    // A verified status lists the server again, and its messages are read from there.
    if (parsed?.kind === 'runtime') {
      void refreshRuntimeEnvironmentStatus(parsed.environmentId, undefined, { force: true })
    }
  }
}

export function subscribeOwnerMessageHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
