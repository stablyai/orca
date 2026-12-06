import { classifyRuntimeEnvironmentHost } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MobileDesktopRelayHosts } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  createPairedServerRelayHosts,
  pairingRevision,
  type RelayableEnvironment
} from '../../ipc/runtime-environments/mobile-relay/paired-server-relay-hosts'
import { watchRuntimeEnvironmentRegistry } from '../../ipc/runtime-environments/catalog/runtime-environment-preference'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'

/** A headless host relays its paired phones to the servers it saved with `orca environment add`.
 *  Never to a WSL host: that belongs to the desktop that runs the distro. */
export function createOrcadRelayHosts(userDataPath: string): {
  hosts: MobileDesktopRelayHosts
  stop: () => void
} {
  const retirementListeners = new Set<(environmentId: string) => void>()
  const stopRetirements = watchRetiredServers(userDataPath, (environmentId) => {
    for (const listener of retirementListeners) {
      listener(environmentId)
    }
  })
  return {
    hosts: {
      ...createPairedServerRelayHosts({
        userDataPath,
        listRelayable: () => listRelayableServers(userDataPath)
      }),
      // No isOwnWslHost: a paired desktop/web client is never relayed from here.
      // Why: the team update policy is applied by desktop-only code, so a host it governs refuses
      // relayed updater writes rather than forward them unchecked.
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
    stop: stopRetirements
  }
}

async function listRelayableServers(userDataPath: string): Promise<RelayableEnvironment[]> {
  return (await listEnvironments(userDataPath))
    .filter((environment) => classifyRuntimeEnvironmentHost(environment).kind !== 'wsl')
    .map((environment) => ({ environment, reach: null }))
}

/** Settings' Remove and re-pair retire a desktop's relay links; headless, `orca environment rm`
 *  and `add` only rewrite the saved list, so a server that leaves it or is paired again is retired
 *  here. A list that cannot be read retires nothing. */
function watchRetiredServers(userDataPath: string, retire: (environmentId: string) => void) {
  let known: ReadonlyMap<string, number> | null = null
  let stopped = false
  let running = false
  let requested = false
  const pass = async (): Promise<void> => {
    const next = new Map(
      (await listEnvironments(userDataPath)).map((environment) => [
        environment.id,
        pairingRevision(environment)
      ])
    )
    if (stopped) {
      return
    }
    for (const [environmentId, revision] of known ?? []) {
      if (next.get(environmentId) !== revision) {
        retire(environmentId)
      }
    }
    known = next
  }
  const request = (): void => {
    requested = true
    if (running) {
      return
    }
    running = true
    void (async () => {
      while (requested && !stopped) {
        requested = false
        await pass().catch((error: unknown) => {
          console.warn('[orcad] Could not read the saved servers for the phone relay:', error)
        })
      }
      running = false
    })()
  }
  request()
  const stopWatch = watchRuntimeEnvironmentRegistry(userDataPath, request, 'Relayed server')
  return () => {
    stopped = true
    stopWatch()
  }
}
