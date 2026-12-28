import { SERVER_EVENT, type ServerRequest } from '#shared/backend/backend-server-calls'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { readRegisteredPairingRevision } from '../runtime/environments/catalog/runtime-environment-registry-root'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../runtime/environments/connections/runtime-environment-transport-generation'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../runtime/environments/requests/runtime-environment-transport-routing'
import { runtimeEnvironmentRevisionFailure } from '../runtime/environments/requests/runtime-environment-revision-guard'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'

export async function invokeServerCall(
  root: string,
  control: BackendPortRpc,
  params: unknown,
  signal: AbortSignal
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop control peer can send this method, never a document.
  const request = params as ServerRequest
  const { selector } = request
  if (request.op === 'revision') {
    return readRegisteredPairingRevision(selector)
  }
  if (request.op === 'call') {
    if (
      !parseRelayedWslHostEnvironmentId(selector) &&
      isRuntimeEnvironmentManuallyDisconnected(selector)
    ) {
      throw new Error(runtimeEnvironmentManualDisconnectReason(selector))
    }
    const { method, params, timeoutMs, revision, background, wake, wakeBudget, personAsked } =
      request
    return callRuntimeEnvironment(root, selector, method, params, timeoutMs, revision, undefined, {
      signal,
      background,
      wake,
      wakeBudget,
      personAsked
    })
  }
  return streamDownload(root, control, request, signal)
}

async function streamDownload(
  root: string,
  control: BackendPortRpc,
  request: Extract<ServerRequest, { op: 'download' }>,
  signal: AbortSignal
): Promise<void> {
  const { id, selector, params, revision, timeoutMs } = request
  const method = 'browser.downloadCopyStream'
  const controller = new AbortController()
  const lifetime = AbortSignal.any([signal, controller.signal])
  const stop = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
    if (retired === selector) {
      controller.abort(new Error('The connection to the server changed. Download it again.'))
    }
  })
  try {
    // An existing download offer, like the normal desktop's, owns a separate one-use stream.
    const environment = await resolveEnvironment(root, selector)
    const changed = runtimeEnvironmentRevisionFailure(environment, revision, method)
    if (changed && !changed.ok) {
      throw new Error(changed.error.message)
    }
    lifetime.throwIfAborted()
    const opened = subscribeRuntimeEnvironment(
      root,
      selector,
      method,
      params,
      timeoutMs,
      {
        onEvent(event) {
          void control
            .call(SERVER_EVENT, { id, event }, lifetime)
            .then(async (ack) => {
              if (
                event.type === 'binary' &&
                !lifetime.aborted &&
                (!(ack instanceof Uint8Array) || !(await opened).sendBinary(ack))
              ) {
                controller.abort(new Error('The server stopped sending the file.'))
              }
            })
            .catch((error: unknown) => controller.abort(error))
        },
        onClose: () => controller.abort(new Error('The server stopped sending the file.'))
      },
      () => !lifetime.aborted,
      lifetime
    )
    const stream = await opened
    try {
      if (!lifetime.aborted) {
        await new Promise<void>((resolve) =>
          lifetime.addEventListener('abort', () => resolve(), { once: true })
        )
      }
      lifetime.throwIfAborted()
    } finally {
      stream.close()
    }
  } finally {
    stop()
    controller.abort()
  }
}
