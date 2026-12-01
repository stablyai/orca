import type { DiscoverMiotsuOptions } from '../discovery/miotsu-discovery'
import { discoverMiotsu } from '../discovery/miotsu-discovery'
import type { MiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusArgs,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuCredentialStore } from './miotsu-credential-store'
import type { MiotsuApiTransport } from './miotsu-api-client'
import { disconnectMiotsu, statusMiotsu, verifyMiotsu } from './miotsu-connection-actions'
import { connectMiotsu } from './miotsu-connect'
import type { MiotsuServiceContext } from './miotsu-service-context'

export type MiotsuConnectionServiceOptions = {
  store: MiotsuCredentialStore
  discoveryTransport?: MiotsuDiscoveryTransport
  apiTransport?: MiotsuApiTransport
  now?: () => number
  discover?: (options: DiscoverMiotsuOptions) => ReturnType<typeof discoverMiotsu>
}

export class MiotsuConnectionService {
  private readonly context: MiotsuServiceContext

  constructor(options: MiotsuConnectionServiceOptions) {
    this.context = {
      store: options.store,
      ...(options.discoveryTransport === undefined
        ? {}
        : { discoveryTransport: options.discoveryTransport }),
      ...(options.apiTransport === undefined ? {} : { apiTransport: options.apiTransport }),
      now: options.now ?? Date.now,
      discover: options.discover ?? discoverMiotsu
    }
  }

  connect(args: MiotsuConnectArgs): Promise<MiotsuConnectResult> {
    return connectMiotsu(this.context, args)
  }

  status(args: MiotsuStatusArgs = {}): Promise<MiotsuStatusResult> {
    return statusMiotsu(this.context, args)
  }

  disconnect(args: MiotsuSelectionArgs = {}): Promise<MiotsuDisconnectResult> {
    return disconnectMiotsu(this.context, args)
  }

  verify(args: MiotsuSelectionArgs = {}): Promise<MiotsuVerifyResult> {
    return verifyMiotsu(this.context, args)
  }
}
