import { randomUUID } from 'node:crypto'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { BrowserError } from '../browser/browser-error'
import type { RpcResponse } from '../runtime/rpc/core'
import {
  captureRemoteCliBrowserScope,
  captureRemoteCliBrowserRevocation,
  remoteCliBrowserScopeController,
  remoteCliBrowserScopeWorkspaceId
} from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { queryHostedBridge } from './backend-hosted-browser-control'

const commands = new Map<string, ReturnType<typeof captureRemoteCliBrowserScope>>()

function stopped(): never {
  throw new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    'The Orca desktop stopped sharing its browser before this command ran.'
  )
}

export async function dispatchHostedBridgeCommand(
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
    return await queryHostedBridge<RpcResponse>(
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
  } finally {
    commands.delete(commandId)
  }
}

export function runHostedBridgeCommand<T>(commandId: string, run: () => T): T {
  const scope = commands.get(commandId)
  if (!scope || scope.revoked?.aborted || scope.hostRevoked?.aborted) {
    stopped()
  }
  return scope.run(run)
}
