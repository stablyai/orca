import { lazyRelayHostClients } from '../provider-relay/lazy-relay-daemon-host'
import { observeDaemon, type DaemonObservations } from './complete-quit-daemon-observation'
import { getAllDaemonAdapters } from '../providers/lifecycle/daemon-provider-routing'
import {
  getDaemonProvider,
  getProviderRelayHostClients
} from '../providers/lifecycle/daemon-provider-state'

export function captureKnownTerminalDaemons(
  observed: DaemonObservations = new Map()
): DaemonObservations {
  const provider = getDaemonProvider()
  const terminals = provider ? getAllDaemonAdapters(provider) : []
  const relays = [...getProviderRelayHostClients(), ...lazyRelayHostClients()]
  for (const terminal of terminals) {
    const identity = terminal.getLastAuthenticatedDaemonIdentity()
    if (identity) {
      observeDaemon(observed, { ...identity, ...terminal.getDaemonEndpoint() })
    }
  }
  for (const client of relays) {
    const identity = client.getLastHelloDaemonIdentity()
    if (identity) {
      observeDaemon(observed, {
        ...identity,
        socketPath: client.socketPath,
        tokenPath: client.tokenPath
      })
    }
  }
  return observed
}
