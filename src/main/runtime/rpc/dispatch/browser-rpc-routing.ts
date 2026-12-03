// Browser calls another process serves: a client-hosted browser, else the desktop browser bridge.

import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext, RpcRequest } from '../core'
import { recordRuntimeFeatureInteraction } from './runtime-feature-interaction'

export async function routeBrowserRpc(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  params: unknown,
  context: RpcContext
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  // Runtime test fakes may omit client-hosted browser routing.
  const clientHostedBrowser = await (runtime.routeClientHostedBrowserRpc?.(
    request.method,
    params,
    context.caller
  ) ?? { handled: false as const })
  if (clientHostedBrowser.handled) {
    recordRuntimeFeatureInteraction(
      runtime,
      request.method,
      clientHostedBrowser.result,
      undefined,
      request.params
    )
    return clientHostedBrowser
  }
  return (
    (await runtime.routeDesktopBrowserBridgeRpc?.(request.method, params, context)) ?? {
      handled: false
    }
  )
}
