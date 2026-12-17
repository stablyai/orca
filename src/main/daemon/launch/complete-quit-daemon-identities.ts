import { lazyRelayHostClients } from '../provider-relay/lazy-relay-daemon-host'
import { getAllDaemonAdapters } from '../providers/lifecycle/daemon-provider-routing'
import {
  getDaemonProvider,
  getProviderRelayHostClients
} from '../providers/lifecycle/daemon-provider-state'

export function knownTerminalDaemonPids(): number[] {
  const provider = getDaemonProvider()
  const terminals = provider ? getAllDaemonAdapters(provider) : []
  const relays = [...getProviderRelayHostClients(), ...lazyRelayHostClients()]
  return [
    ...terminals.map((terminal) => terminal.getLastAuthenticatedDaemonIdentity()?.pid),
    ...relays.map((relay) => relay.getLastAuthenticatedDaemonPid())
  ].filter((pid): pid is number => pid !== undefined)
}
