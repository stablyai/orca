import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { errorMessage } from '#shared/errors/error-message'

export function runtimeTerminalErrorMessage(error: unknown): string {
  if (error instanceof RuntimeRpcCallError) {
    return error.message
  }
  return errorMessage(error)
}
