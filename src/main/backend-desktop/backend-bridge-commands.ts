import { randomUUID } from 'node:crypto'
import type { HostedBridgeQuery } from '#shared/backend/backend-hosted-browser'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { BrowserError } from '../browser/browser-error'
import {
  captureRemoteCliBrowserRevocation,
  captureRemoteCliBrowserScope,
  remoteCliBrowserScopeController,
  remoteCliBrowserScopeWorkspaceId
} from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcResponse } from '../runtime/rpc/core'

type BridgeQuery = <T>(request: HostedBridgeQuery, signal?: AbortSignal) => Promise<T>

const commands = new Map<string, ReturnType<typeof captureRemoteCliBrowserScope>>()

function stopped(): never {
  throw new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    'The Orca desktop stopped sharing its browser before this command ran.'
  )
}

export async function dispatchHostedBridgeCommand(
  query: BridgeQuery,
  method: string,
  params: Record<string, unknown>
): Promise<RpcResponse> {
  const scope = captureRemoteCliBrowserScope()
  const workspaceId = remoteCliBrowserScopeWorkspaceId()
  const controller = remoteCliBrowserScopeController()
  const environmentId = controller?.environmentId
  if (!controller || !environmentId || !workspaceId || !scope.revoked) {
    stopped()
  }
  captureRemoteCliBrowserRevocation()()
  const commandId = randomUUID()
  commands.set(commandId, scope)
  try {
    return await query<RpcResponse>(
      {
        op: 'bridgeDispatch',
        commandId,
        method,
        params,
        workspaceId,
        controller: { ...controller, environmentId }
      },
      scope.revoked
    )
  } catch (error) {
    if (
      scope.revoked.aborted ||
      scope.hostRevoked?.aborted ||
      error instanceof RemoteRuntimeClientError
    ) {
      stopped()
    }
    throw error
  } finally {
    commands.delete(commandId)
  }
}

export function checkHostedBridgeCommand(commandId: string): void {
  const scope = commands.get(commandId)
  if (!scope || scope.revoked?.aborted || scope.hostRevoked?.aborted) {
    stopped()
  }
}

export function runHostedBridgeCommand<T>(commandId: string, run: () => T): T {
  const scope = commands.get(commandId)
  if (!scope || scope.revoked?.aborted || scope.hostRevoked?.aborted) {
    stopped()
  }
  return scope.run(run)
}
