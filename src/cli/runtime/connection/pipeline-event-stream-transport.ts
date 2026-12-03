import {
  PIPELINE_EVENT_STREAM_METHODS,
  type PipelineEventSubscribe
} from '../../../shared/pipelines/v2/pipeline-event-stream-contract'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { subscribeRemoteRuntimeTransport } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'
import { CLI_CLIENT_CAPABILITIES } from './websocket-transport'

export type PipelineEventTransportConsumer = {
  signal: AbortSignal
  onFrame: (value: unknown) => void
}

export function deliverPipelineEventResponse(
  params: PipelineEventSubscribe,
  consumer: PipelineEventTransportConsumer,
  response: RuntimeRpcResponse<unknown>
): void {
  if (!response.ok) {
    throw new RuntimeRpcFailureError(response)
  }
  if (params.expectedRuntimeId && response._meta.runtimeId !== params.expectedRuntimeId) {
    throw new RuntimeClientError(
      'pipeline_runtime_identity_changed',
      'Pipeline runtime identity changed'
    )
  }
  consumer.onFrame(response.result)
}

export async function followRemotePipelineEvents(
  connection: PairedRuntimeConnection,
  params: PipelineEventSubscribe,
  consumer: PipelineEventTransportConsumer
): Promise<void> {
  const { signal } = consumer
  const closed = Promise.withResolvers<void>()
  const stop = () => closed.resolve()
  signal.addEventListener('abort', stop, { once: true })
  try {
    const subscription = await subscribeRemoteRuntimeTransport(
      connection,
      PIPELINE_EVENT_STREAM_METHODS.subscribe,
      params,
      3000,
      {
        onResponse: (response) => {
          try {
            deliverPipelineEventResponse(params, consumer, response)
          } catch (error) {
            closed.reject(error)
          }
        },
        onError: closed.reject,
        onClose: stop
      },
      { signal, clientCapabilities: CLI_CLIENT_CAPABILITIES }
    )
    try {
      await closed.promise
    } finally {
      subscription.close()
    }
  } catch (error) {
    if (error instanceof RemoteRuntimeClientError) {
      throw new RuntimeClientError(error.code, error.message, error.data)
    }
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
