// A paired machine's host list is current only while this window stays in contact with it: a host
// can stop idle while the window is away. On losing contact its hosts stop being followed; on
// regaining it the list is read again (a read of the machine itself, which never wakes a host)
// before anything automatic reaches them, so a reconnect never wakes an idle-stopped host (E9).
import {
  markRelayedWslMachineUnverified,
  noteRelayedWslMachineContactRegained,
  readRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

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
      const before = connected.get(machine)
      connected.set(machine, now)
      // A machine first seen out of contact counts as lost too: its hosts may have been listed
      // since the last look, from a list read before the loss.
      if (before !== false && !now) {
        markRelayedWslMachineUnverified(machine)
      } else if (before === false && now) {
        noteRelayedWslMachineContactRegained(machine)
        // Only this machine's list: another machine's slow answer must not hold this one's back.
        deps.relist(machine)
      }
    }
  }
  check()
  return deps.subscribe(check)
}
