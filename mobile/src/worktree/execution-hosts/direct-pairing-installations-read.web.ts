import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import {
  BRIDGE_DIRECT_PAIRINGS_VERB,
  directPairingsResultSchema,
  type DirectPairingIdentity
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-direct-pairings-verb'

export type DirectPairingFilter = {
  installationIds: ReadonlySet<string>
  pairings?: readonly DirectPairingIdentity[]
}

const NONE: DirectPairingFilter = { installationIds: new Set() }

function isPageBridge(
  client: RpcClient
): client is RpcClient & Pick<BridgeRpcClient, 'callNativeVerb' | 'getShellSession'> {
  return (
    'callNativeVerb' in client &&
    typeof client.callNativeVerb === 'function' &&
    'getShellSession' in client &&
    typeof client.getShellSession === 'function'
  )
}

function toFilter(result: unknown): DirectPairingFilter | null {
  const parsed = directPairingsResultSchema.safeParse(result)
  if (!parsed.success) {
    return null
  }
  return {
    installationIds: new Set(parsed.data.installationIds),
    ...(parsed.data.pairings !== undefined ? { pairings: parsed.data.pairings } : {})
  }
}

/** The installations (and runtime identities when the shell supports them) this phone pairs with directly.
 *  Falls back to `{}` for older shells that reject `includeRuntimeIds`. */
export async function readDirectPairingInstallations(
  client: RpcClient
): Promise<DirectPairingFilter> {
  if (
    !isPageBridge(client) ||
    client.getShellSession()?.grants.native.includes(BRIDGE_DIRECT_PAIRINGS_VERB) !== true
  ) {
    return NONE
  }
  try {
    const reply = await client.callNativeVerb(BRIDGE_DIRECT_PAIRINGS_VERB, {
      includeRuntimeIds: true
    })
    return toFilter(reply.result) ?? NONE
  } catch {
    try {
      const reply = await client.callNativeVerb(BRIDGE_DIRECT_PAIRINGS_VERB, {})
      return toFilter(reply.result) ?? NONE
    } catch {
      return NONE
    }
  }
}
