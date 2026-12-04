import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { BridgeReplyRefusedError } from '../../mobile-web-shell/bridge/client-state/bridge-client-errors'
import type { BridgeRefusal } from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-snapshot-client'

const BRIDGE_REPLY_TOO_LARGE: BridgeRefusal = 'reply-too-large'

// The list is larger than a hop carries: every read fails the same way until the list shrinks.
export function isOversizeCatalogError(error: unknown): boolean {
  if (error instanceof WorktreeCatalogReadError) {
    return error.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE
  }
  if (error instanceof BridgeReplyRefusedError) {
    return error.refusal === BRIDGE_REPLY_TOO_LARGE
  }
  // The app's own refusal to hand the reply over arrives rebuilt, with the refusal as its code.
  return error instanceof Error && 'code' in error && error.code === BRIDGE_REPLY_TOO_LARGE
}

// Shown verbatim so broken remote hosts stay diagnosable instead of looking empty (STA-3123).
export function catalogErrorCode(error: unknown): string | null {
  if (isHostNotConnectedError(error)) {
    return null
  }
  if (isOversizeCatalogError(error)) {
    return RUNTIME_RPC_REPLY_TOO_LARGE_CODE
  }
  if (error instanceof WorktreeCatalogReadError) {
    return error.code
  }
  return error instanceof RpcIncompatibleReplyError ? 'invalid_response' : 'network_error'
}
