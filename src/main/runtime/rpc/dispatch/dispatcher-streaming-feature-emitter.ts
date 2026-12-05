import type { FeatureInteractionId } from '../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcEnvelopeMeta, RpcRequest, RpcResponse } from '../core'
import { scrubBrowserPasswordRpcResponse } from '../responses/browser-password-reply-response'
import { successResponse } from '../responses/rpc-response'
import { recordRuntimeFeatureInteraction } from './runtime-feature-interaction'

export function createDispatcherStreamingFeatureEmitter(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  meta: RpcEnvelopeMeta,
  reply: (response: RpcResponse) => void
) {
  const recordedFeatureInteractions = new Set<FeatureInteractionId>()
  const emit = (result: unknown): void => {
    recordRuntimeFeatureInteraction(
      runtime,
      request.method,
      result,
      recordedFeatureInteractions,
      request.params
    )
    const response = successResponse(request.id, meta, result)
    response.streaming = true
    // Each streamed `browser.*` event (a watched page's URL or title, a dialog's text) is scrubbed
    // of filled passwords like a single reply.
    reply(scrubBrowserPasswordRpcResponse(request.method, response))
  }
  return { emit, recordedFeatureInteractions }
}
