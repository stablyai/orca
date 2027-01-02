import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { assertClipboardImageByteLengthWithinLimit } from '#shared/clipboard/clipboard-image'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import {
  callRuntimeEnvironment,
  type ServerPairing
} from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import { relayedWslHostCall } from '../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import {
  refusal,
  teammateViewCall
} from '../../runtime/environments/teammate-view/teammate-view-channel'

const CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS = 512 * 1024
const CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS = 30_000

/** One clipboard upload call on the host. A WSL host relayed through a paired machine goes on that
 *  machine's relay, naming the host; it is refused before sending when the machine can't relay. */
function sendClipboardUploadCall(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  pairing: ServerPairing,
  method: string,
  params: unknown,
  /** Cleanup nobody asked for: it must never wake a host Orca stopped idle. */
  background = false
): ReturnType<typeof callRuntimeEnvironment> {
  // The paste itself; its later chunks only follow it.
  const personAsked = !background && method === 'clipboard.startImageUpload'
  if (desktopServerCalls) {
    const wakeBudget = personAsked ? undefined : false
    return desktopServerCalls.call(
      userDataPath,
      runtimeEnvironmentId,
      method,
      params,
      CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS,
      undefined,
      undefined,
      { pairing, background, wake: !background, personAsked, wakeBudget, fromWindow }
    )
  }
  if (!fromWindow) {
    return isTeammateViewOwner(runtimeEnvironmentId)
      ? Promise.resolve(refusal(`teammate-view:${method}`))
      : Promise.reject(new Error('Calling a paired server requires an Orca window.'))
  }
  return (
    teammateViewCall({ selector: runtimeEnvironmentId, method, params }, fromWindow) ??
    relayedWslHostCall(userDataPath, {
      selector: runtimeEnvironmentId,
      method,
      params,
      timeoutMs: CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS,
      background,
      wake: !background,
      personAsked,
      wakeBudget: method === 'clipboard.startImageUpload' ? undefined : false
    }) ??
    callRuntimeEnvironment(
      userDataPath,
      runtimeEnvironmentId,
      method,
      params,
      CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS,
      undefined,
      undefined,
      // A paste is the user's own act: it may wake an idle-stopped WSL host (#46567).
      background ? { background: true } : { wake: true, ...(personAsked ? { personAsked } : {}) }
    )
  )
}

async function callRuntimeClipboardMethod<Method extends TypedReplyMethod>(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  pairing: ServerPairing,
  method: Method,
  params: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]>
async function callRuntimeClipboardMethod(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  pairing: ServerPairing,
  method: 'clipboard.abortImageUpload' | 'clipboard.appendImageUploadChunk',
  params: unknown,
  background?: boolean
): Promise<unknown>
async function callRuntimeClipboardMethod(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  pairing: ServerPairing,
  method: string,
  params: unknown,
  background?: boolean
): Promise<unknown> {
  const response = await sendClipboardUploadCall(
    userDataPath,
    runtimeEnvironmentId,
    fromWindow,
    pairing,
    method,
    params,
    background
  )
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

async function saveClipboardImageBase64InRuntime(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  contentBase64: string,
  connectionId: string | null,
  fileName?: string
): Promise<string> {
  const pairing: ServerPairing = {}
  const startResponse = await sendClipboardUploadCall(
    userDataPath,
    runtimeEnvironmentId,
    fromWindow,
    pairing,
    'clipboard.startImageUpload',
    { expectedBase64Length: contentBase64.length, connectionId, ...(fileName ? { fileName } : {}) }
  )
  if (!startResponse.ok) {
    throw new Error(startResponse.error.message)
  }
  const result = startResponse.result
  if (
    !result ||
    typeof result !== 'object' ||
    typeof (result as { uploadId?: unknown }).uploadId !== 'string'
  ) {
    throw new Error('Remote clipboard image upload returned an invalid id')
  }
  const { uploadId } = result as { uploadId: string }
  try {
    for (
      let offset = 0;
      offset < contentBase64.length;
      offset += CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
    ) {
      await callRuntimeClipboardMethod(
        userDataPath,
        runtimeEnvironmentId,
        fromWindow,
        pairing,
        'clipboard.appendImageUploadChunk',
        {
          uploadId,
          offset,
          contentBase64: contentBase64.slice(
            offset,
            offset + CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
          )
        }
      )
    }
    const remotePath = await callRuntimeClipboardMethod(
      userDataPath,
      runtimeEnvironmentId,
      fromWindow,
      pairing,
      'clipboard.commitImageUpload',
      { uploadId }
    )
    if (typeof remotePath !== 'string') {
      throw new Error('Remote clipboard image save returned an invalid path')
    }
    return remotePath
  } catch (error) {
    // Release failed chunked-upload slots immediately rather than wait for TTL cleanup.
    await callRuntimeClipboardMethod(
      userDataPath,
      runtimeEnvironmentId,
      fromWindow,
      pairing,
      'clipboard.abortImageUpload',
      { uploadId },
      true
    ).catch(() => {})
    throw error
  }
}

// connectionId belongs to the runtime's SSH registry; null targets the runtime host itself.
export function saveClipboardImageBufferInRuntime(
  userDataPath: string,
  runtimeEnvironmentId: string,
  fromWindow: boolean,
  buffer: Buffer,
  connectionId: string | null = null,
  /** The name the server saves it under; a host that predates names drops it and names it itself. */
  fileName?: string
): Promise<string> {
  assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
  return saveClipboardImageBase64InRuntime(
    userDataPath,
    runtimeEnvironmentId,
    fromWindow,
    buffer.toString('base64'),
    connectionId,
    fileName
  )
}
