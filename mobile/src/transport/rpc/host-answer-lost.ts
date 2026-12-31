import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '#shared/remote-runtime/recipe-vm-wake'
import { isWriteUnconfirmed } from './remembered-write'
import { RpcIncompatibleReplyError } from './rpc-incompatible-reply-error'
import { RpcRefusedError } from './rpc-refused-error'

/** What a paired desktop answers for a forwarded call once its connection to the server ends. */
const RELAY_ENDED_CODES = new Set([
  'remote_runtime_unavailable',
  'invalid_runtime_response',
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
])

/** The host may have made the change. */
export function isAnswerLost(error: unknown): boolean {
  return (
    isWriteUnconfirmed(error) ||
    error instanceof RpcIncompatibleReplyError ||
    (error instanceof RpcRefusedError && RELAY_ENDED_CODES.has(error.code))
  )
}
