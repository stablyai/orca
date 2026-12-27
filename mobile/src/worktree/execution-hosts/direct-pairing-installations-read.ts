import type { DirectPairingIdentity } from '../../mobile-web-shell/bridge/native-capabilities/bridge-direct-pairings-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

export type DirectPairingFilter = {
  installationIds: ReadonlySet<string>
  pairings?: readonly DirectPairingIdentity[]
}

const NONE: DirectPairingFilter = { installationIds: new Set() }

/** Only a page hides relayed copies (the shell answers it from its record); native lists show all. */
export async function readDirectPairingInstallations(
  _client: RpcClient
): Promise<DirectPairingFilter> {
  return NONE
}
