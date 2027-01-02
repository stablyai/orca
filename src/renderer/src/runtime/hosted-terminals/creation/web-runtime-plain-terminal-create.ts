import { errorMessage } from '#shared/errors/error-message'
import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isRuntimeRequestUnsent,
  RuntimeRpcCallError,
  unwrapRuntimeRpcResult
} from '@/runtime/rpc/calls/runtime-rpc-result'
import type { captureRuntimeEnvironmentCall } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import type {
  CreateWebRuntimeSessionTerminalOnHostArgs,
  WebRuntimeTerminalCreateOutcome
} from './terminal-create-contracts'
import { buildPlainCreateTerminalParams } from './web-runtime-plain-terminal-create-params'

/**
 * Refusals given before a terminal opens, by this app or by the host. Any other error may follow the create: a host that
 * stops waiting for its own window answers `runtime_error` while that window still opens the tab.
 */
const REFUSED_BEFORE_CREATE_CODES: ReadonlySet<string> = new Set([
  'account_preparation_failed',
  'forbidden',
  'invalid_argument',
  'repo_not_found',
  'selector_ambiguous',
  'selector_not_found'
])

/** The create was sent and nothing proves that it was refused, so the terminal may exist. */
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
    const neverCreated =
      isRuntimeRequestUnsent(error) ||
      (error instanceof RuntimeRpcCallError &&
        (isMethodUnknown(error) || REFUSED_BEFORE_CREATE_CODES.has(error.code)))
    throw neverCreated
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
