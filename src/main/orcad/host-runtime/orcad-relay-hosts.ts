import { classifyRuntimeEnvironmentHost } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MobileDesktopRelayHosts } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  createPairedServerRelayHosts,
  pairingRevision,
  type PairedServerRelayHosts
} from '../../ipc/runtime-environments/mobile-relay/paired-server-relay-hosts'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusOwner
} from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { readSavedRuntimeEnvironmentIds } from '../../ipc/runtime-environments/catalog/runtime-environment-saved-ids'
import type { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { findRelayableEnvironment } from '../../ipc/runtime-environments/mobile-relay/relayable-runtime-environments'
import { withExactEnvironmentLookups } from '../../../shared/remote-runtime/host-store/runtime-environment-exact-lookups'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { createRemovedServerPhoneRevocations } from '../../runtime/mobile-desktop-relay/removed-server-phone-revocations'

const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000

/** A headless host relays its paired phones to the servers it saved with `orca environment add`.
 *  Never to a WSL host: that belongs to the desktop that runs the distro. */
export function createOrcadRelayHosts(userDataPath: string): {
  hosts: MobileDesktopRelayHosts
  stop: () => void
} {
  const servers = createPairedServerRelayHosts({
    userDataPath,
    listRelayable: async () =>
      (await listEnvironments(userDataPath))
        .filter(isRelayableServer)
        .map((environment) => ({ environment, reach: null })),
    // The desktop's exact-ID lookup (no names, shared hosts or teammate views), WSL hosts excluded.
    findRelayable: async (environmentId) => {
      const entry = await findRelayableEnvironment(userDataPath, environmentId)
      return entry && isRelayableServer(entry.environment)
        ? { environment: entry.environment, reach: null }
        : undefined
    }
  })
  const retirementListeners = new Set<(environmentId: string) => void>()
  let live = true
  const revocations = createRemovedServerPhoneRevocations({
    userDataPath,
    isHostSaved: async (hostPublicKeyB64) =>
      (await listEnvironments(userDataPath)).some((environment) =>
        environment.endpoints.some((endpoint) => endpoint.publicKeyB64 === hostPublicKeyB64)
      )
  })
  const watch = watchSavedServers({
    read: () => listEnvironments(userDataPath),
    readSavedIds: () => readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false }),
    onCatalogChanged: servers.onCatalogChanged,
    retire: (environmentId) => {
      for (const listener of retirementListeners) {
        listener(environmentId)
      }
    },
    added: async (environment, stillListed) => {
      if (isRelayableServer(environment)) {
        await activateRelayStatusOwner(userDataPath, environment.id, () => live && stillListed())
      }
    },
    removed: (environmentId, lastListed) => {
      // Its status owner and sockets would otherwise keep the removed pairing verified and connected.
      closeRemoteRuntimeRequestConnection(environmentId)
      // The phones it minted for this host outlive the record: only its pairing can drop them.
      // A tunnelled server's endpoint is a forward that ends with the record, so none is dialed.
      if (lastListed && isRelayableServer(lastListed) && !dialsThroughTunnel(lastListed)) {
        void revocations.add(lastListed)
      }
    }
  })
  return {
    hosts: {
      ...servers,
      resolve: async (environmentId, openingMethod, signal) => {
        const host = await servers.resolve(environmentId, openingMethod, signal)
        if (host) {
          watch.noteResolved(environmentId, host.pairingRevision)
        }
        return host
      },
      // No isOwnWslHost: a paired desktop/web client is never relayed from here.
      // Why: the team update policy is applied by desktop-only code, so a host it governs refuses
      // relayed updater calls rather than forward them unchecked.
      enforceUpdaterPolicy: async ({ method, params }) =>
        getActiveTeamCapabilities()?.teamPolicy === undefined
          ? { kind: 'forward', params }
          : {
              kind: 'respond',
              response: {
                id: method,
                ok: false,
                error: {
                  code: 'remote_update_policy_blocked',
                  message: 'Your team manages Orca updates. Update this server from the Orca app.'
                },
                _meta: { runtimeId: null }
              }
            },
      // A headless host renders no browser pages for its servers.
      hostsBrowserPage: () => false,
      onEnvironmentRetired: (listener) => {
        retirementListeners.add(listener)
        return () => retirementListeners.delete(listener)
      }
    },
    stop: () => {
      live = false
      watch.stop()
      revocations.stop()
    }
  }
}

function isRelayableServer(environment: KnownRuntimeEnvironment): boolean {
  return classifyRuntimeEnvironmentHost(environment).kind !== 'wsl'
}

function dialsThroughTunnel(environment: KnownRuntimeEnvironment): boolean {
  return Boolean(environment.orcadDeployment) || environment.connectionDependency === 'ssh-tunnel'
}

/** What a desktop's runtime-environment handlers do for its saved servers, for a host that has none:
 *  - `added` sees each server new or paired again since the last read, so its status owner is
 *    active and a server coming back publishes contact: the relay then re-syncs its phones.
 *    One that rejects is retried with backoff while that pairing stays listed.
 *  - `retire` ends the relay links of a server that left the listing or was paired again
 *    (`orca environment rm` / `add` only rewrite it). `removed` closes its connections, but only
 *    once the saved ids prove it deleted: an unreadable record is unlisted yet still saved.
 *  Every server a link resolved is checked by a later read, even one before any read succeeded;
 *  a failed read, or saved ids that can't be read while a removal is unproven, is retried. */
export function watchSavedServers(deps: {
  read: () => Promise<readonly KnownRuntimeEnvironment[]>
  /** Every id still saved, unreadable records included; null when that can't be proven. */
  readSavedIds: () => Promise<ReadonlySet<string> | null>
  onCatalogChanged: PairedServerRelayHosts['onCatalogChanged']
  retire: (environmentId: string) => void
  added: (environment: KnownRuntimeEnvironment, stillListed: () => boolean) => Promise<void> | void
  /** `lastListed`: the record as last read, absent for a server no read ever listed. */
  removed: (environmentId: string, lastListed?: KnownRuntimeEnvironment) => void
}): { noteResolved: (environmentId: string, revision?: number) => void; stop: () => void } {
  // Every pairing a link resolved that no read has reconciled yet, all kept: a server paired again
  // twice during one read must still retire the link on its first pairing.
  let pending = new Map<string, Set<number | undefined>>()
  let listed = new Map<string, number>()
  // Unlisted, but not yet proven deleted.
  const unlisted = new Set<string>()
  // Each server as last read, kept past its removal for what `removed` still owes it.
  const lastListed = new Map<string, KnownRuntimeEnvironment>()
  const removed = (environmentId: string): void => {
    const environment = lastListed.get(environmentId)
    lastListed.delete(environmentId)
    deps.removed(environmentId, environment)
  }
  const notePending = (environmentId: string, revision: number | undefined): void => {
    const revisions = pending.get(environmentId) ?? new Set()
    revisions.add(revision)
    pending.set(environmentId, revisions)
  }
  let stopped = false
  let running = false
  let requested = false
  let retryMs = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const addRetries = new Map<string, ReturnType<typeof setTimeout>>()
  const add = async (environment: KnownRuntimeEnvironment, delayMs = 0): Promise<void> => {
    const { id } = environment
    const revision = pairingRevision(environment)
    const stillListed = (): boolean => !stopped && listed.get(id) === revision
    clearTimeout(addRetries.get(id))
    try {
      await deps.added(environment, stillListed)
    } catch (error) {
      console.warn('[orcad] Could not watch a saved server for the phone relay:', error)
      if (stillListed()) {
        const nextMs = nextRetryMs(delayMs)
        const retry = (): void => {
          if (stillListed()) {
            void add(environment, nextMs)
          }
        }
        clearTimeout(addRetries.get(id))
        addRetries.set(id, setTimeout(retry, nextMs).unref())
      }
    }
    // Removed while `added` was pending: close whatever it made after the removal closed the rest.
    if (!stopped && !listed.has(id) && !unlisted.has(id)) {
      removed(id)
    }
  }
  const pass = async (): Promise<void> => {
    const checking = pending
    // Resolved during the read: checked by the next one.
    pending = new Map()
    let saved: readonly KnownRuntimeEnvironment[]
    try {
      saved = await deps.read()
    } catch (error) {
      for (const [environmentId, revisions] of checking) {
        for (const revision of revisions) {
          notePending(environmentId, revision)
        }
      }
      throw error
    }
    if (stopped) {
      return
    }
    const next = new Map(
      saved.map((environment) => [environment.id, pairingRevision(environment)] as const)
    )
    // `listed` is the pairing last applied: a link that resolved the new one since can't hide
    // a re-pair from the links still on the old one.
    for (const environmentId of new Set([...checking.keys(), ...listed.keys()])) {
      const revision = next.get(environmentId)
      if (
        revision === undefined ||
        [...(checking.get(environmentId) ?? [])].some((resolved) => resolved !== revision) ||
        (listed.has(environmentId) && listed.get(environmentId) !== revision)
      ) {
        deps.retire(environmentId)
      }
      if (revision === undefined) {
        unlisted.add(environmentId)
      }
    }
    const previous = listed
    listed = next
    for (const environment of saved) {
      unlisted.delete(environment.id)
      lastListed.set(environment.id, environment)
      if (previous.get(environment.id) !== next.get(environment.id)) {
        void add(environment)
      }
    }
    await closeDeleted()
  }
  const closeDeleted = async (): Promise<void> => {
    if (unlisted.size === 0) {
      return
    }
    const savedIds = await deps.readSavedIds()
    if (stopped) {
      return
    }
    if (!savedIds) {
      throw new Error('Could not prove which saved servers were removed')
    }
    for (const environmentId of unlisted) {
      if (!savedIds.has(environmentId)) {
        unlisted.delete(environmentId)
        removed(environmentId)
      }
    }
  }
  const request = (): void => {
    requested = true
    if (running || stopped) {
      return
    }
    running = true
    void (async () => {
      while (requested && !stopped) {
        requested = false
        try {
          await pass()
          retryMs = 0
        } catch (error) {
          console.warn('[orcad] Could not read the saved servers for the phone relay:', error)
          retryMs = nextRetryMs(retryMs)
          clearTimeout(retryTimer)
          retryTimer = setTimeout(request, retryMs)
          retryTimer.unref?.()
        }
      }
      running = false
    })()
  }
  request()
  // The watch takes its first snapshot later: a write between that and the read above is not an
  // event, so read again once it has.
  const stopWatch = deps.onCatalogChanged?.(request, { onSeeded: request })
  return {
    // A read that starts after this checks it, even if the list never changes again.
    noteResolved: (environmentId, revision) => {
      const reconciled = listed.has(environmentId) && listed.get(environmentId) === revision
      if (!reconciled && !pending.get(environmentId)?.has(revision)) {
        notePending(environmentId, revision)
        request()
      }
    },
    stop: () => {
      stopped = true
      clearTimeout(retryTimer)
      for (const timer of addRetries.values()) {
        clearTimeout(timer)
      }
      stopWatch?.()
    }
  }
}

function nextRetryMs(previousMs: number): number {
  return Math.min(Math.max(FIRST_RETRY_MS, previousMs * 2), MAX_RETRY_MS)
}

/** The owner's lookup and its probes, retries included, never take a server named like the id. */
export function activateRelayStatusOwner(
  userDataPath: string,
  environmentId: string,
  live: () => boolean
): Promise<void> {
  return withExactEnvironmentLookups(() =>
    activateStatusOwner(
      environmentId,
      () => getRuntimeEnvironmentStatusOwner(userDataPath, environmentId),
      live
    )
  )
}

/** `live` is read after the owner resolves: a relay stopped, or a server removed, meanwhile starts no
 *  status work. */
export async function activateStatusOwner(
  environmentId: string,
  owner: () => Promise<Pick<RuntimeHostStatusOwner, 'activate'>>,
  live: () => boolean
): Promise<void> {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    return
  }
  const resolved = await owner()
  if (live() && !isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    resolved.activate()
  }
}
