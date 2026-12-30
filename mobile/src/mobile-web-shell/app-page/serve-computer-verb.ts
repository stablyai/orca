import { phoneSharedAgents } from '../../bots/shared-agents/phone-shared-agents'
import { serveSharedAgentsVerb } from '../../bots/shared-agents/shared-agents-verb-server'
import { processDeviceStore } from '../../device-store/device-store'
import { directPairingInstallationIds } from '../../host-descriptors/direct-pairing-installations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { BRIDGE_DIRECT_PAIRINGS_VERB } from '../bridge/native-capabilities/bridge-direct-pairings-verb'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import { BRIDGE_SHARED_AGENTS_VERB } from '../bridge/native-capabilities/bridge-shared-agents-verb'
import { BRIDGE_STORE_VERB } from '../bridge/native-capabilities/bridge-store-verb'
import { serveDeviceStoreVerb } from '../native-capabilities/device-store-verb-server'

/** The verbs whose answer is one computer's. The computer is the bridge's, never the page's to name. */
export function serveComputerVerb(
  hostId: string,
  client: RpcClient | null,
  verb: BridgeNativeVerb,
  params: unknown
): Promise<unknown> {
  if (verb === BRIDGE_STORE_VERB) {
    return serveDeviceStoreVerb(
      processDeviceStore(),
      { hostId, pathname: '', ownsHostArea: false },
      params
    )
  }
  if (verb === BRIDGE_SHARED_AGENTS_VERB) {
    return serveSharedAgentsVerb(phoneSharedAgents(), hostId, params, { client })
  }
  return verb === BRIDGE_DIRECT_PAIRINGS_VERB
    ? Promise.resolve({ installationIds: directPairingInstallationIds(hostId) })
    : Promise.reject(new Error(`${verb} is not served per computer`))
}
