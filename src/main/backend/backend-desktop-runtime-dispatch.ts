import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import type { BackendDocumentBinding } from '#shared/backend/backend-service-contract'
import { BACKEND_EMULATOR_INVOKES } from '#shared/backend/backend-emulator-ipc-channels'
import { BackendRuntimeCoreIpcInvokeParamsSchema } from '#shared/backend/backend-runtime-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { desktopRuntimeDispatchOptions } from '../runtime/client/desktop-renderer-runtime-capabilities'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { BackendDocumentDelivery } from './backend-document-delivery'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeSubscribeParamsSchema
} from '#shared/backend/backend-runtime-contract'

const snapshotStreams = new Set([
  'agentSession.subscribe',
  'agentSession.subscribeStatus',
  'layout.subscribe'
])

function deliveryPolicy(method: string, response: RuntimeRpcResponse<unknown>) {
  if (!snapshotStreams.has(method) || !response.ok) {
    return 'unlimited'
  }
  const event = response.result
  return event &&
    typeof event === 'object' &&
    'type' in event &&
    (event.type === 'snapshot' || event.type === 'reset')
    ? 'snapshot'
    : 'update'
}

export async function dispatchDesktopRuntime(
  dispatcher: RpcDispatcher,
  control: BackendPortRpc,
  method: string,
  params: unknown,
  signal: AbortSignal,
  delivery?: BackendDocumentDelivery
): Promise<unknown> {
  if (method === BACKEND_RUNTIME_CALL_METHOD) {
    const rpc = BackendRuntimeCallParamsSchema.parse(params)
    return dispatcher.dispatch(
      {
        id: 'desktop-ipc',
        authToken: 'desktop-ipc',
        orchestrationContractVersion:
          rpc.orchestration?.contractVersion ?? ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: rpc.orchestration?.requestId,
        method: rpc.method,
        params: rpc.params
      },
      {
        ...desktopRuntimeDispatchOptions(rpc.connectionId, signal, rpc.method),
        windowKey: rpc.windowKey
      }
    )
  }

  const rpc = BackendRuntimeSubscribeParamsSchema.parse(params)
  const end = delivery ? new AbortController() : undefined
  const streamSignal =
    delivery && end ? AbortSignal.any([signal, delivery.signal, end.signal]) : signal
  if (streamSignal.aborted) {
    return null
  }
  let emittedError = false
  // Serialize per-subscription frames so bursts use at most 1 stream credit and never drop frames.
  let eventTail: Promise<void> = Promise.resolve()
  await dispatcher.dispatchStreamingObjects(
    {
      id: rpc.subscriptionId,
      authToken: 'desktop-ipc',
      method: rpc.method,
      params: rpc.params
    },
    (response: RuntimeRpcResponse<unknown>) => {
      if (streamSignal.aborted || '_keepalive' in response) {
        return
      }
      if (!response.ok) {
        emittedError = true
      }
      if (delivery) {
        if (
          !delivery.send(
            { t: 'runtime', c: rpc.subscriptionId, p: response },
            deliveryPolicy(rpc.method, response)
          ) ||
          emittedError
        ) {
          end?.abort()
        }
        return
      }
      eventTail = eventTail.then(async () => {
        if (signal.aborted) {
          return
        }
        try {
          await control.call(
            BACKEND_RUNTIME_STREAM_EVENT_METHOD,
            {
              connectionId: rpc.connectionId,
              subscriptionId: rpc.subscriptionId,
              response
            },
            signal
          )
        } catch {}
      })
    },
    { ...desktopRuntimeDispatchOptions(rpc.connectionId, streamSignal), windowKey: rpc.windowKey }
  )
  if (emittedError) {
    await eventTail
    return null
  }
  // Hold streaming calls open until cancelled so listener-installing dispatchers detect disconnects.
  if (!streamSignal.aborted) {
    await new Promise<void>((resolve) =>
      streamSignal.addEventListener('abort', () => resolve(), { once: true })
    )
  }
  return null
}

export async function dispatchBackendCoreInvoke(
  coreIpcHost: BackendCoreIpcHost,
  documentLifecycle: BackendDocumentSenderLifecycle,
  incarnation: string,
  params: unknown,
  signal: AbortSignal,
  binding?: BackendDocumentBinding
): Promise<unknown> {
  const invoke = BackendRuntimeCoreIpcInvokeParamsSchema.parse(params)
  if (
    process.parentPort &&
    BACKEND_EMULATOR_INVOKES.some((channel) => channel === invoke.channel)
  ) {
    const owner = binding && documentLifecycle.deviceSender(binding)
    if (!owner) {
      throw new Error('The document has ended.')
    }
    return coreIpcHost.invoke(invoke, signal, owner)
  }
  // Settings sends no owner. Quit Completely must never sweep a replacement backend.
  if (
    invoke.channel === 'pty:management:killAll' &&
    invoke.args.length &&
    invoke.args[0] !== incarnation
  ) {
    throw new Error('Backend changed during Quit Completely.')
  }
  return coreIpcHost.invoke(invoke, signal)
}
