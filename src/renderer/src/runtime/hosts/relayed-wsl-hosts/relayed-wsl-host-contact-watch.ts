// A paired machine's host list is current only while this window stays in contact with it: a host
// can stop idle while the window is away. On losing contact its hosts stop being followed; on
// regaining it the list is read again (a read of the machine itself, which never wakes a host)
// before anything automatic reaches them, so a reconnect never wakes an idle-stopped host.
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { AppState } from '@/store/types'
import {
  isEphemeralVmRuntimeEnvironment,
  isWslHostRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  markRelayedWslMachineUnverified,
  noteRelayedWslMachineContactRegained,
  relayedWslMachineContactEpoch,
  readRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'

export function canRelayWslHosts(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'>,
  id: string,
  entry = state.runtimeStatusByEnvironmentId.get(id)
): boolean {
  const machine = runtimeEnvironmentById(state.runtimeEnvironments, id)
  const platform = lastVerifiedRuntimeStatus(entry)?.hostPlatform
  return (
    !!machine &&
    // Only Windows runs WSL, but a browser's one server may also share SSH hosts, whatever its OS.
    (!platform || platform === 'win32' || isWebClientLocation()) &&
    !isWslHostRuntimeEnvironment(machine) &&
    !isEphemeralVmRuntimeEnvironment(machine)
  )
}

export function watchRelayedWslMachineContact(deps: {
  machineConnected: (pairedEnvironmentId: string) => boolean
  subscribe: (listener: () => void) => () => void
  relist: (pairedEnvironmentId: string) => void
}): () => void {
  const connected = new Map<string, boolean>()
  const check = (): void => {
    const machines = new Set(readRelayedWslHosts().map((host) => host.pairedEnvironmentId))
    for (const machine of machines) {
      const now = deps.machineConnected(machine)
      // Revocation clears the contact epoch, so a relisted machine starts fresh.
      const wasOffline =
        connected.get(machine) === false && relayedWslMachineContactEpoch(machine) > 0
      connected.set(machine, now)
      // A machine first seen out of contact counts as lost too: its hosts may have been listed
      // since the last look, from a list read before the loss.
      if (!wasOffline && !now) {
        markRelayedWslMachineUnverified(machine)
      } else if (wasOffline && now) {
        noteRelayedWslMachineContactRegained(machine)
        // Only this machine's list: another machine's slow answer must not hold this one's back.
        deps.relist(machine)
      }
    }
  }
  check()
  return deps.subscribe(check)
}
