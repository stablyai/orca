import type {
  BrowserAutomationCall,
  HostedBrowserQuery
} from '#shared/backend/backend-hosted-browser'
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

type Invoke = <T>(run: () => T) => T
const commands = new Map<string, Invoke>()

async function dispatchCommand(
  call: Extract<HostedBrowserQuery, { commandId: string }>,
  signal: AbortSignal,
  invoke: Invoke
): Promise<RpcResponse> {
  commands.set(call.commandId, invoke)
  try {
    return await queryHostedBridge<RpcResponse>(call, signal)
  } finally {
    commands.delete(call.commandId)
  }
}

export function dispatchHostedPageAutomation(
  call: BrowserAutomationCall,
  signal: AbortSignal,
  beforeInvoke: () => void
): Promise<RpcResponse> {
  return dispatchCommand({ op: 'pageAutomation', ...call }, signal, (run) => {
    beforeInvoke()
    return run()
  })
}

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
  return dispatchCommand(
    {
      op: 'bridgeDispatch',
      commandId: randomUUID(),
      method,
      params,
      workspaceId,
      controller: { ...controller, environmentId }
    },
    scope.revoked,
    (run) => {
      if (scope.revoked?.aborted || scope.hostRevoked?.aborted) {
        stopped()
      }
      return scope.run(run)
    }
  )
}

export function runHostedBridgeCommand<T>(commandId: string, run: () => T): T {
  const invoke = commands.get(commandId)
  if (!invoke) {
    stopped()
  }
  return invoke(run)
}
