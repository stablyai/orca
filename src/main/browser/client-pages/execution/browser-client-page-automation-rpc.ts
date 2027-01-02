import { randomUUID } from 'node:crypto'
import type { RpcRequest, RpcResponse } from '../../../runtime/rpc/core'
import type { RpcCallerIdentity } from '../../../runtime/rpc/callers/rpc-caller-identity'
import type { BrowserClientPageAutomationRpc } from './browser-client-page-automation-runtime'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  UNCONFIRMED_AGENT_RPC_CALLER
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '#shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'

export function browserClientPageAutomationRpc(
  dispatch: (
    request: RpcRequest,
    options: { caller: RpcCallerIdentity; signal: AbortSignal; beforeInvoke(): void }
  ) => Promise<RpcResponse>
): BrowserClientPageAutomationRpc {
  return async (method, params, agent, signal, beforeInvoke) => {
    let guardError: unknown = null
    const runGuard = (): void => {
      try {
        if (signal.aborted) {
          throw new BrowserClientPageCommandError('browser_client_page_command_aborted')
        }
        beforeInvoke?.()
      } catch (error) {
        guardError = error
        throw error
      }
    }
    runGuard()
    const response = await dispatch(
      { id: randomUUID(), authToken: 'local-browser-client-automation', method, params },
      // Why: the cursor, glow and tab badge key off an agent caller; relayed people are not one.
      {
        signal,
        caller:
          agent === undefined
            ? UNCONFIRMED_AGENT_RPC_CALLER
            : agent
              ? LOCAL_CLI_RPC_CALLER
              : DESKTOP_RPC_CALLER,
        beforeInvoke: runGuard
      }
    )
    if (guardError !== null) {
      throw guardError
    }
    if (!response.ok) {
      const mismatch = BrowserExpectedUrlMismatch.safeParse(response.error.data)
      throw new BrowserClientPageCommandError(response.error.code, {
        expectedUrlMismatch: mismatch.success ? mismatch.data : undefined,
        detail: response.error.message
      })
    }
    return response.result
  }
}
