import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

// Only missing permits a destructive route bounce; ambiguous/transient failures remain unknown.
export type WorktreeShowResolution = 'present' | 'missing' | 'unknown'

const NOT_FOUND_CODE = 'selector_not_found'

export function classifyWorktreeShowResponse(response: RpcResponse): WorktreeShowResolution {
  if (response.ok) {
    return 'present'
  }
  if (response.error.code === NOT_FOUND_CODE) {
    return 'missing'
  }
  // Older desktops wrap the code in runtime_error; any other code never counts, whatever its message says.
  if (response.error.code !== 'runtime_error') {
    return 'unknown'
  }
  return hasRuntimeRpcErrorCode(response.error.message, NOT_FOUND_CODE) ? 'missing' : 'unknown'
}
