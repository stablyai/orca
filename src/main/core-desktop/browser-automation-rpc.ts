import { randomUUID } from 'node:crypto'
import type { BrowserClientPageAutomationRpc } from '../browser/client-pages/execution/browser-client-page-automation-runtime'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcResponse } from '../runtime/rpc/core'
import type { BrowserAutomationCall } from '#shared/backend/backend-hosted-browser'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '../../shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from '../browser/client-pages/execution/browser-client-page-command-failure'

export function dispatchBrowserAutomation(
  dispatcher: RpcDispatcher,
  { commandId, method, params, agent }: BrowserAutomationCall,
  signal: AbortSignal,
  beforeInvoke?: () => void
): Promise<RpcResponse> {
  return dispatcher.dispatch(
    { id: commandId, authToken: 'local-browser-client-automation', method, params },
    // The cursor, glow and tab badge key off an agent caller.
    { signal, caller: agent ? LOCAL_CLI_RPC_CALLER : DESKTOP_RPC_CALLER, beforeInvoke }
  )
}

export function createBrowserAutomationRpc(
  dispatch: (
    call: BrowserAutomationCall,
    signal: AbortSignal,
    beforeInvoke: () => void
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
      { commandId: randomUUID(), method, params, agent },
      signal,
      runGuard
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
