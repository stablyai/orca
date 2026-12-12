import { DirectRpcClient } from './direct-rpc-client'
import type { MobileDirectDial } from '../connection/mobile-direct-dial'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { ConnectionState } from '../connection/connection-state'
import type { PrepareMobileDeviceKeyAuth } from '../encryption/mobile-device-key-auth-contract'
import type { RpcClient } from './rpc-client-contract'

export type ConnectOptions = {
  routes?: MobileDirectDial
  onStateChange?: (state: ConnectionState) => void
  onLog?: ConnectionLogSink
  /** The paired host, so the capabilities its loaded page declares are advertised too. */
  hostId?: string
  /** True when this host already connected in the current app session (survives manual Retry). */
  previouslyConnected?: boolean
  /** Optional native Ed25519 device-key auth session provider (injected by native host lifecycle). */
  prepareDeviceKeyAuth?: PrepareMobileDeviceKeyAuth
}

export function connect(
  endpoint: string,
  deviceToken: string,
  serverPublicKeyB64: string,
  optionsOrLegacy?: ConnectOptions | ((state: ConnectionState) => void)
): RpcClient {
  const options: ConnectOptions =
    typeof optionsOrLegacy === 'function'
      ? { onStateChange: optionsOrLegacy }
      : (optionsOrLegacy ?? {})
  return new DirectRpcClient(endpoint, deviceToken, serverPublicKeyB64, options)
}
