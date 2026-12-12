import {
  RouteError,
  type RoutePreferences
} from '../../../src/shared/remote-runtime/routes/route-preferences'
import { mutateStoredHosts } from './host-list-mutation-queue'
import type { HostProfile, StoredHostProfile } from './host-profile'

/** The compatibility address and the ordered list always commit in the same host-list mutation. */
export function saveHostRoutePreferences(
  host: Pick<HostProfile, 'id' | 'publicKeyB64'>,
  previousEndpoint: string,
  prefs: RoutePreferences,
  endpoint: string,
  expectedRevision: number
): Promise<void> {
  return mutateStoredHosts((hosts) => {
    const index = hosts.findIndex((h) => h.id === host.id)
    const current = hosts[index]
    if (
      !current ||
      current.publicKeyB64 !== host.publicKeyB64 ||
      current.endpoint !== previousEndpoint ||
      (current.routePreferences?.revision ?? 0) !== expectedRevision
    ) {
      throw new RouteError('conflict')
    }
    const next: StoredHostProfile = {
      ...current,
      endpoint,
      directEndpointOrigin: endpoint === current.endpoint ? current.directEndpointOrigin : 'manual',
      routePreferences: prefs
    }
    const updated = hosts.slice()
    updated[index] = next
    return updated
  })
}
