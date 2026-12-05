import type { RpcClient } from '../rpc/rpc-client-contract'

/** A subscription the logical client replays onto each physical session it migrates to. */
export type SubscriptionRecord = {
  method: string
  params: unknown
  listener: (result: unknown) => void
  options?: Parameters<RpcClient['subscribe']>[3]
  disposePhysical: (() => void) | null
  cancelled: boolean
}
