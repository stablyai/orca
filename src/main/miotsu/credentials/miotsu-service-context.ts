import type { DiscoverMiotsuOptions, discoverMiotsu } from '../discovery/miotsu-discovery'
import type { MiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import type { MiotsuCredentialStore } from './miotsu-credential-store'
import type { MiotsuApiTransport } from './miotsu-api-client'

export type MiotsuServiceContext = {
  store: MiotsuCredentialStore
  discoveryTransport?: MiotsuDiscoveryTransport
  apiTransport?: MiotsuApiTransport
  now: () => number
  discover: (options: DiscoverMiotsuOptions) => ReturnType<typeof discoverMiotsu>
}
