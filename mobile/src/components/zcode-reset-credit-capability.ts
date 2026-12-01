import { ZCODE_RESET_CREDIT_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRuntimeCapability } from '../transport/connection/use-runtime-capability'

export function useZcodeResetCreditCapability(
  client: RpcClient | null,
  connected: boolean
): boolean {
  return useRuntimeCapability(client, connected, ZCODE_RESET_CREDIT_RUNTIME_CAPABILITY)
}
