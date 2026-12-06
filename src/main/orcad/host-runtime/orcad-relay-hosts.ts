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
import { isRuntimeEnvironmentManuallyDisconnected } from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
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
        .map((environment) => ({ environment, reach: null }))
  })
  const retirementListeners = new Set<(environmentId: string) => void>()
  const watch = watchSavedServers({
    read: () => listEnvironments(userDataPath),
    onCatalogChanged: servers.onCatalogChanged,
    retire: (environmentId) => {
      for (const listener of retirementListeners) {
        listener(environmentId)
      }
    },
    saved: (environment) => {
      if (isRelayableServer(environment)) {
        void activateStatusOwner(userDataPath, environment.id)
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
    stop: watch.stop
  }
}

function isRelayableServer(environment: KnownRuntimeEnvironment): boolean {
  return classifyRuntimeEnvironmentHost(environment).kind !== 'wsl'
}

/** Two jobs a desktop's runtime-environment handlers do, for a host that has none:
 *  - `saved` sees each saved server per read, so its status owner stays active and a server
 *    coming back publishes contact: the relay then re-syncs its delegated phones.
 *  - `retire` ends the relay links of a server that left the saved list or was paired again
 *    (`orca environment rm` / `add` only rewrite it). Every server a link resolved is checked,
 *    so a link opened before any full read is retired too; a failed read is retried. */
export function watchSavedServers(deps: {
  read: () => Promise<readonly KnownRuntimeEnvironment[]>
  onCatalogChanged: PairedServerRelayHosts['onCatalogChanged']
  retire: (environmentId: string) => void
  saved: (environment: KnownRuntimeEnvironment) => void
}): { noteResolved: (environmentId: string, revision?: number) => void; stop: () => void } {
  let seen = new Map<string, number | undefined>()
  let stopped = false
  let running = false
  let requested = false
  let retryMs = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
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
        deps.retire(environmentId)
      }
    }
    // Servers resolved during the read are checked against the next read.
    const resolvedMeanwhile = [...seen].filter(([id, revision]) => before.get(id) !== revision)
    seen = new Map([...next, ...resolvedMeanwhile])
    saved.forEach(deps.saved)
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
          retryMs = Math.min(Math.max(FIRST_RETRY_MS, retryMs * 2), MAX_RETRY_MS)
          clearTimeout(retryTimer)
          retryTimer = setTimeout(request, retryMs)
          retryTimer.unref?.()
        }
      }
      running = false
    })()
  }
  request()
  const stopWatch = deps.onCatalogChanged?.(request)
  return {
    noteResolved: (environmentId, revision) => {
      seen.set(environmentId, revision)
    },
    stop: () => {
      stopped = true
      clearTimeout(retryTimer)
      stopWatch?.()
    }
  }
}

async function activateStatusOwner(userDataPath: string, environmentId: string): Promise<void> {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    return
  }
  try {
    const owner = await getRuntimeEnvironmentStatusOwner(userDataPath, environmentId)
    if (!isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
      owner.activate()
    }
  } catch (error) {
    console.warn('[orcad] Could not watch a saved server for the phone relay:', error)
  }
}
