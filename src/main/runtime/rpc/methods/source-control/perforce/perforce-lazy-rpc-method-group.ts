import { prefixRpcMethodGroup } from '../../../lazy-rpc-method-group'

/** Loads the Perforce RPC methods on first use, like Git's. */
export const PERFORCE_LAZY_RPC_METHOD_GROUP = prefixRpcMethodGroup(
  ['perforce.'],
  async () => (await import('./perforce')).PERFORCE_METHODS
)
