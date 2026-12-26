import { errorMessage } from '#shared/errors/error-message'
import { UNREACHED_RUNTIME_HOST_CODES } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { captureRuntimeEnvironmentCall } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import type {
  CreateWebRuntimeSessionTerminalOnHostArgs,
  WebRuntimeTerminalCreateOutcome
} from './terminal-create-contracts'
import { buildPlainCreateTerminalParams } from './web-runtime-plain-terminal-create-params'

/** The create was sent and no answer came back, so the terminal may exist on the host. */
class TerminalCreateUnconfirmedError extends Error {
  override readonly name = 'TerminalCreateUnconfirmedError'
}

export async function createPlainHostTerminal(
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>,
  environmentId: string,
  args: CreateWebRuntimeSessionTerminalOnHostArgs
): Promise<RuntimeMobileSessionCreateTerminalResult['tab']> {
  const params = await buildPlainCreateTerminalParams(environmentId, args)
  try {
    const response = await callEnvironment({
      method: 'session.tabs.createTerminal',
      params,
      timeoutMs: 15_000
    })
    return unwrapRuntimeRpcResult(
      response as RuntimeRpcResponse<RuntimeMobileSessionCreateTerminalResult>
    ).tab
  } catch (error) {
    const answered =
      error instanceof RuntimeRpcCallError && !UNREACHED_RUNTIME_HOST_CODES.has(error.code)
    throw answered
      ? error
      : new TerminalCreateUnconfirmedError(errorMessage(error), { cause: error })
  }
}

// A caught value has no narrower type.
export function failedTerminalCreateOutcome(error: unknown): WebRuntimeTerminalCreateOutcome {
  return {
    status: 'failed',
    message: errorMessage(error),
    ...(error instanceof TerminalCreateUnconfirmedError ? { unconfirmed: true as const } : {})
  }
}
