import { isRecord } from '#shared/validation/record'
import { SERVER_EVENT, type ServerRequest } from '#shared/backend/backend-server-calls'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import { shareIdOfSharedSelector } from '#shared/workspace/identity/shared-folder-workspace-id'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { readRegisteredPairingRevision } from '../runtime/environments/catalog/runtime-environment-registry-root'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { ensureRemoteRuntimeSharedControlConnection } from '../runtime/environments/connections/runtime-environment-request-connections'
import { resolveManagedRuntimeEnvironment } from '../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../runtime/environments/connections/runtime-environment-transport-generation'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../runtime/environments/requests/runtime-environment-transport-routing'
import {
  refusal,
  teammateViewCall
} from '../runtime/environments/teammate-view/teammate-view-channel'
import { runtimeEnvironmentRevisionFailure } from '../runtime/environments/requests/runtime-environment-revision-guard'

const rangeMethods = new Set([
  'files.readDocPreviewChunk',
  'files.readTerminalArtifactChunk',
  'files.readChunk'
])

export async function invokeServerCall(
  root: string,
  control: BackendPortRpc,
  params: unknown,
  signal: AbortSignal,
  incarnation: string
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop control peer can send this method, never a document.
  const request = params as ServerRequest
  const { selector } = request
  if (request.op === 'call') {
    if (request.incarnation !== undefined && request.incarnation !== incarnation) {
      throw new Error('The backend restarted.')
    }
    const { method, params, timeoutMs, options } = request
    if (
      request.fromWindow !== true &&
      (request.fromWindow === false ||
        method.startsWith('clipboard.') ||
        method.startsWith('agentSessionAttachment.'))
    ) {
      if (isTeammateViewOwner(selector)) {
        return { response: refusal(`teammate-view:${method}`), incarnation }
      }
      throw new Error('Calling a paired server requires an Orca window.')
    }
    if (
      !parseRelayedWslHostEnvironmentId(selector) &&
      isRuntimeEnvironmentManuallyDisconnected(selector)
    ) {
      throw new Error(runtimeEnvironmentManualDisconnectReason(selector))
    }
    const view = teammateViewCall({ selector, method, params }, request.fromWindow === true)
    if (view) {
      return { response: await view, incarnation }
    }
    const revision =
      request.revision ??
      (shareIdOfSharedSelector(selector) || sharedHostKey(selector)
        ? undefined
        : await readRegisteredPairingRevision(selector, root))
    signal.throwIfAborted()
    const call = [root, selector, method, params, timeoutMs] as const
    const response = await callRuntimeEnvironment(...call, revision, undefined, {
      ...options,
      signal
    })
    if (response.ok && rangeMethods.has(method)) {
      if (!isRecord(response.result) || typeof response.result.contentBase64 !== 'string') {
        throw new Error('The paired machine returned an unreadable file chunk.')
      }
      const { contentBase64, ...metadata } = response.result
      response.result = { ...metadata, bytes: Buffer.from(contentBase64, 'base64') }
    }
    return { response, revision, incarnation }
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
  let stop: (() => void) | undefined
  try {
    // An existing download offer, like the normal desktop's, owns a separate one-use stream.
    const environment = await resolveManagedRuntimeEnvironment(
      root,
      selector,
      undefined,
      method,
      lifetime
    )
    const changed = runtimeEnvironmentRevisionFailure(environment, revision, method)
    if (changed && !changed.ok) {
      throw new Error(changed.error.message)
    }
    lifetime.throwIfAborted()
    // Opening the first connection would itself count as a change.
    ensureRemoteRuntimeSharedControlConnection(
      environment.id,
      getPreferredPairedRuntimeConnection(environment)
    )
    stop = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
      if (retired === selector) {
        controller.abort(new Error('The connection to the server changed. Download it again.'))
      }
    })
    const pinned = environment.pairingRevision ?? environment.createdAt
    const opened = subscribeRuntimeEnvironment(
      root,
      selector,
      method,
      params,
      timeoutMs,
      {
        onEvent(event) {
          void control
            .call(SERVER_EVENT, { id, event, revision: pinned }, lifetime)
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
    stop?.()
    controller.abort()
  }
}
