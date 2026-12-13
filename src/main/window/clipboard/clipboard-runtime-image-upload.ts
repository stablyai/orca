import { assertClipboardImageByteLengthWithinLimit } from '../../../shared/clipboard/clipboard-image'
import {
  appendClipboardImageUploadChunks,
  type ClipboardImageUploadSlot
} from '../../../shared/clipboard/clipboard-image-chunk-upload'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'

const CLIPBOARD_IMAGE_SINGLE_FRAME_FALLBACK_BASE64_CHARS = 256 * 1024
const CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS = 30_000

async function callRuntimeClipboardMethod<TResult>(
  userDataPath: string,
  runtimeEnvironmentId: string,
  method: string,
  params: unknown,
  timeoutMs = CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
): Promise<TResult> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    runtimeEnvironmentId,
    method,
    params,
    timeoutMs,
    undefined,
    undefined,
    // A paste is the user's own act: it may wake an idle-stopped WSL host (#46567).
    { wake: true }
  )
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result as TResult
}

async function saveClipboardImageBase64InRuntime(
  userDataPath: string,
  runtimeEnvironmentId: string,
  contentBase64: string,
  connectionId: string | null,
  fileName?: string
): Promise<string> {
  const startResponse = await callRuntimeEnvironment(
    userDataPath,
    runtimeEnvironmentId,
    'clipboard.startImageUpload',
    { expectedBase64Length: contentBase64.length, connectionId, ...(fileName ? { fileName } : {}) },
    CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS,
    undefined,
    undefined,
    // A paste is the user's own act: it may wake an idle-stopped WSL host (#46567).
    { wake: true }
  )
  if (!startResponse.ok) {
    if (
      startResponse.error.code === 'method_not_found' &&
      contentBase64.length <= CLIPBOARD_IMAGE_SINGLE_FRAME_FALLBACK_BASE64_CHARS
    ) {
      return callRuntimeClipboardMethod<string>(
        userDataPath,
        runtimeEnvironmentId,
        'clipboard.saveImageAsTempFile',
        { contentBase64, connectionId }
      )
    }
    throw new Error(startResponse.error.message)
  }
  const result = startResponse.result
  if (
    !result ||
    typeof result !== 'object' ||
    !('uploadId' in result) ||
    typeof result.uploadId !== 'string'
  ) {
    throw new Error('Remote clipboard image upload returned an invalid id')
  }
  const slot: ClipboardImageUploadSlot = {
    uploadId: result.uploadId,
    acceptsOutOfOrderChunks:
      'acceptsOutOfOrderChunks' in result && result.acceptsOutOfOrderChunks === true
  }
  const { uploadId } = slot
  try {
    await appendClipboardImageUploadChunks(
      slot,
      contentBase64,
      (chunk, timeoutMs) =>
        callRuntimeClipboardMethod(
          userDataPath,
          runtimeEnvironmentId,
          'clipboard.appendImageUploadChunk',
          chunk,
          timeoutMs
        ),
      CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
    )
    const remotePath = await callRuntimeClipboardMethod<string>(
      userDataPath,
      runtimeEnvironmentId,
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
      'clipboard.abortImageUpload',
      {
        uploadId
      }
    ).catch(() => {})
    throw error
  }
}

// connectionId belongs to the runtime's SSH registry; null targets the runtime host itself.
export function saveClipboardImageBufferInRuntime(
  userDataPath: string,
  runtimeEnvironmentId: string,
  buffer: Buffer,
  connectionId: string | null = null,
  /** The name the server saves it under; a host that predates names drops it and names it itself. */
  fileName?: string
): Promise<string> {
  assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
  return saveClipboardImageBase64InRuntime(
    userDataPath,
    runtimeEnvironmentId,
    buffer.toString('base64'),
    connectionId,
    fileName
  )
}
