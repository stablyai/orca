import { classifyRuntimeEnvironmentHost } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MobileDesktopRelayHosts } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  createPairedServerRelayHosts,
  pairingRevision,
  type PairedServerRelayHosts
} from '../../ipc/runtime-environments/mobile-relay/paired-server-relay-hosts'
import { getRuntimeEnvironmentStatusOwner } from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { retireRemoteRuntimeTransports } from '../../ipc/runtime-environments/connections/runtime-environment-transport-retirement'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { readSavedRuntimeEnvironmentIds } from '../../ipc/runtime-environments/catalog/runtime-environment-saved-ids'
import type { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { findRelayableEnvironment } from '../../ipc/runtime-environments/mobile-relay/relayable-runtime-environments'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'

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
  const watch = watchSavedServers({
    read: () => listEnvironments(userDataPath),
    readSavedIds: () => readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false }),
    onCatalogChanged: servers.onCatalogChanged,
    retire: (environmentId) => {
      for (const listener of retirementListeners) {
        listener(environmentId)
      }
    },
    added: (environment) =>
      isRelayableServer(environment)
        ? activateStatusOwner(
            environment.id,
            () => getRuntimeEnvironmentStatusOwner(userDataPath, environment.id),
            () => live
          )
        : true,
    // Its status owner and sockets would otherwise keep the removed pairing verified and connected.
    removed: retireRemoteRuntimeTransports
  })
  return {
    hosts: {
      ...servers,
      resolve: async (environmentId, openingMethod, signal, openingBackground, audience) => {
        const host = await servers.resolve(
          environmentId,
          openingMethod,
          signal,
          openingBackground,
          audience
        )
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
      retirementListeners.clear()
    }
  }
}

function isRelayableServer(environment: KnownRuntimeEnvironment): boolean {
  return classifyRuntimeEnvironmentHost(environment).kind !== 'wsl'
}

/** What a desktop's runtime-environment handlers do for its saved servers, for a host that has none:
 *  - `added` sees each server new or paired again since the last read, so its status owner is
 *    active and a server coming back publishes contact: the relay then re-syncs its phones.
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
  added: (environment: KnownRuntimeEnvironment) => Promise<boolean> | boolean | void
  removed: (environmentId: string) => void
}): { noteResolved: (environmentId: string, revision?: number) => void; stop: () => void } {
  let seen = new Map<string, number | undefined>()
  let listed = new Map<string, number>()
  // Track confirmed activations separately from listed revisions so a failed activation retries
  // without re-retiring live links, while successful activations stay deduplicated.
  const activated = new Map<string, number>()
  const activating = new Map<string, { revision: number; attempt: symbol }>()
  // Unlisted, but not yet proven deleted.
  const unlisted = new Set<string>()
  let stopped = false
  let running = false
  let requested = false
  let retryMs = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const allSettled = (): boolean => {
    if (unlisted.size > 0 || activating.size > 0) {
      return false
    }
    for (const [id, revision] of listed) {
      if (activated.get(id) !== revision) {
        return false
      }
    }
    return true
  }
  const scheduleRetry = (): void => {
    if (stopped || retryTimer !== undefined) {
      return
    }
    retryMs = Math.min(Math.max(FIRST_RETRY_MS, retryMs * 2), MAX_RETRY_MS)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      request()
    }, retryMs)
    retryTimer.unref?.()
  }
  const pass = async (): Promise<void> => {
    const before = new Map(seen)
    const saved = await deps.read()
    if (stopped) {
      return
    }
    const next = new Map(
      saved.map((environment) => [environment.id, pairingRevision(environment)] as const)
    )
    for (const [environmentId, revision] of before) {
      if (!next.has(environmentId) || next.get(environmentId) !== revision) {
        activated.delete(environmentId)
        activating.delete(environmentId)
        deps.retire(environmentId)
      }
      if (!next.has(environmentId)) {
        unlisted.add(environmentId)
      }
    }
    // Servers resolved during the read are checked against the next read.
    const resolvedMeanwhile = [...seen].filter(([id, revision]) => before.get(id) !== revision)
    seen = new Map([...next, ...resolvedMeanwhile])
    listed = next
    let needsActivationRetry = false
    for (const environment of saved) {
      const revision = next.get(environment.id)!
      unlisted.delete(environment.id)
      if (
        activated.get(environment.id) === revision ||
        activating.get(environment.id)?.revision === revision
      ) {
        continue
      }
      const result = deps.added(environment)
      if (result && typeof result === 'object' && 'then' in result) {
        const attempt = Symbol('activation')
        activating.set(environment.id, { revision, attempt })
        void result.then(
          (ok) => {
            if (activating.get(environment.id)?.attempt !== attempt) {
              return
            }
            activating.delete(environment.id)
            if (stopped || listed.get(environment.id) !== revision) {
              return
            }
            if (ok === false) {
              scheduleRetry()
            } else {
              activated.set(environment.id, revision)
              if (allSettled()) {
                retryMs = 0
              }
            }
          },
          () => {
            if (activating.get(environment.id)?.attempt !== attempt) {
              return
            }
            activating.delete(environment.id)
            if (!stopped && listed.get(environment.id) === revision) {
              scheduleRetry()
            }
          }
        )
      } else if (result === false) {
        needsActivationRetry = true
      } else {
        activated.set(environment.id, revision)
      }
    }
    await closeDeleted()
    if (needsActivationRetry) {
      scheduleRetry()
    } else if (allSettled()) {
      retryMs = 0
    }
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
        deps.removed(environmentId)
        unlisted.delete(environmentId)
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
        } catch (error) {
          console.warn('[orcad] Could not read the saved servers for the phone relay:', error)
          scheduleRetry()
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
      if (!seen.has(environmentId) || seen.get(environmentId) !== revision) {
        seen.set(environmentId, revision)
        request()
      }
    },
    stop: () => {
      stopped = true
      clearTimeout(retryTimer)
      retryTimer = undefined
      stopWatch?.()
    }
  }
}

/** `live` is read after the owner resolves: a relay stopped meanwhile starts no status work. */
export async function activateStatusOwner(
  environmentId: string,
  owner: () => Promise<Pick<RuntimeHostStatusOwner, 'activate'>>,
  live: () => boolean
): Promise<boolean> {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    return true
  }
  try {
    const resolved = await owner()
    if (live() && !isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
      resolved.activate()
    }
    return true
  } catch (error) {
    console.warn('[orcad] Could not watch a saved server for the phone relay:', error)
    return !live()
  }
}
