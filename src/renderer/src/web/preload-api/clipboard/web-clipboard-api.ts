import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { AppMenuSelectionAction } from '../../../../../shared/ui-chrome/app-menu-selection-action'
import { beginWebClipboardWrite, noteClipboardWrite } from '@/lib/clipboard/clipboard-copy-order'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { seedCommittedAttachmentImageBlob } from '@/components/editor/document-images/local-image-src-seed'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { generatedNoteImageRowsDecode } from '../../../../../shared/native-chat/media-notes/generated-note-image-rows'
import { decodeBase64Bytes, encodeBase64Bytes } from '@/lib/base64-bytes'
import {
  agentSessionPastedImageName,
  type AgentSessionAttachmentClipboardTarget
} from '../../../../../shared/agent-session/agent-session-attachments'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { saveClipboardImageAsWebAgentSessionAttachment } from '../agents/web-agent-session-attachment-upload'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import {
  CLIPBOARD_IMAGE_MAX_BASE64_CHARS,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit,
  clipboardFormatsIncludeImage,
  clipboardImageThumbnailSize,
  type ClipboardImageThumbnail
} from '../../../../../shared/clipboard/clipboard-image'
import { assertClipboardTextWriteWithinLimitWithYield } from '../../../../../shared/clipboard/clipboard-text'
import { blobToBase64, convertImageBlobToPng } from '@/lib/clipboard/images/image-blob-png'
import { copyClipboardTextViaExecCommand } from './web-clipboard-copy-fallback'
import { callRuntimeEnvelope, callRuntimeResult } from '../../runtime/client/web-runtime-calls'

export const CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS = 512 * 1024

export const CLIPBOARD_IMAGE_SINGLE_FRAME_FALLBACK_BASE64_CHARS = 256 * 1024

export const CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS = 30_000

export function assertClipboardImageBlobWithinLimit(blob: Blob): void {
  assertClipboardImageByteLengthWithinLimit(blob.size)
}

async function readClipboardImageBlob(): Promise<Blob | null> {
  const clipboard = navigator.clipboard as
    | (Clipboard & { read?: () => Promise<ClipboardItem[]> })
    | undefined
  if (!clipboard?.read) {
    return null
  }
  const items = await clipboard.read()
  for (const item of items) {
    const imageType = item.types.find((type) => type.startsWith('image/'))
    if (imageType) {
      return item.getType(imageType)
    }
  }
  return null
}

/** Decode once for a small composer preview while the full clipboard image uploads to the runtime. */
export async function readClipboardImageThumbnail(): Promise<ClipboardImageThumbnail | null> {
  const blob = await readClipboardImageBlob()
  if (!blob) {
    return null
  }
  assertClipboardImageBlobWithinLimit(blob)
  const bitmap = await createImageBitmap(blob)
  try {
    assertClipboardImageDimensionsWithinLimit(bitmap)
    const thumbnailSize = clipboardImageThumbnailSize(bitmap)
    const canvas = document.createElement('canvas')
    canvas.width = thumbnailSize.width
    canvas.height = thumbnailSize.height
    try {
      const context = canvas.getContext('2d')
      if (!context) {
        return null
      }
      context.drawImage(bitmap, 0, 0, thumbnailSize.width, thumbnailSize.height)
      return { dataUrl: canvas.toDataURL('image/png'), height: bitmap.height, width: bitmap.width }
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  } finally {
    bitmap.close()
  }
}

async function readClipboardImagePngBlob(eventImage?: Blob): Promise<Blob | null> {
  const blob = eventImage ?? (await readClipboardImageBlob())
  if (!blob) {
    return null
  }
  assertClipboardImageBlobWithinLimit(blob)
  return convertImageBlobToPng(blob, { downscaleToFit: true })
}

export async function performWebSelectionAction(action: AppMenuSelectionAction): Promise<boolean> {
  try {
    return document.execCommand?.(action === 'select-all' ? 'selectAll' : action) === true
  } catch {
    return false
  }
}

export async function writeWebClipboardText(text: string): Promise<void> {
  const assertCurrent = await beginWebClipboardWrite(
    assertClipboardTextWriteWithinLimitWithYield(text)
  )
  assertCurrent()
  const clipboard = navigator.clipboard
  if (typeof clipboard?.writeText === 'function') {
    try {
      await clipboard.writeText(text)
      return
    } catch (error) {
      assertCurrent()
      // Preserve the current user-activation turn for the synchronous fallback.
      if (copyClipboardTextViaExecCommand(text)) {
        return
      }
      throw error
    }
  }
  if (!copyClipboardTextViaExecCommand(text)) {
    throw new Error('Clipboard write is unavailable in this browser context')
  }
}

// Matches the desktop's secret clear (clipboard-secret-clear.ts).
const SECRET_CLIPBOARD_CLEAR_MS = 60_000

/** A secret copy: cleared after a minute only if the browser still lets this page read it, so never promised. */
export async function writeWebSecretClipboardText(text: string): Promise<{ clearsLater: false }> {
  await writeWebClipboardText(text)
  setTimeout(() => {
    const clipboard = navigator.clipboard
    // Some contexts can write but not read; then nothing can be compared, so nothing is cleared.
    if (typeof clipboard?.readText !== 'function' || typeof clipboard.writeText !== 'function') {
      return
    }
    Promise.resolve()
      .then(() => clipboard.readText())
      .then((current) => (current === text ? clipboard.writeText('') : undefined))
      .catch(() => {})
  }, SECRET_CLIPBOARD_CLEAR_MS)
  return { clearsLater: false }
}

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,'

export async function writeWebClipboardImage(dataUrl: string): Promise<void> {
  if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error('Clipboard image must be a PNG data URL')
  }
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') {
    throw new Error('Image clipboard is unavailable in this browser context')
  }
  const bytes = decodeBase64Bytes(dataUrl.slice(PNG_DATA_URL_PREFIX.length))
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  noteClipboardWrite()
  await navigator.clipboard.write([
    new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })
  ])
}

export async function saveClipboardImageAsTempFileInRuntime(
  contentBase64: string,
  args?: {
    connectionId?: string | null
    runtimeEnvironmentId?: string | null
    /** The name the server saves it under; a server that predates names names it itself. */
    fileName?: string
  }
): Promise<string> {
  if (contentBase64.length > CLIPBOARD_IMAGE_MAX_BASE64_CHARS) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  const connectionId = args?.connectionId ?? null
  const startResponse = await callRuntimeEnvelope(
    'clipboard.startImageUpload',
    {
      expectedBase64Length: contentBase64.length,
      connectionId,
      ...(args?.fileName ? { fileName: args.fileName } : {})
    },
    CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
  )
  if (!startResponse.ok) {
    if (
      isMethodMissing(startResponse.error, HOSTS_BEFORE.v1_4_36) &&
      contentBase64.length <= CLIPBOARD_IMAGE_SINGLE_FRAME_FALLBACK_BASE64_CHARS
    ) {
      return callRuntimeResult(
        'clipboard.saveImageAsTempFile',
        { contentBase64, connectionId },
        CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
      )
    }
    throw new Error(startResponse.error.message)
  }

  const { uploadId } = startResponse.result
  try {
    for (
      let offset = 0;
      offset < contentBase64.length;
      offset += CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
    ) {
      await callRuntimeResult(
        'clipboard.appendImageUploadChunk',
        {
          uploadId,
          offset,
          contentBase64: contentBase64.slice(
            offset,
            offset + CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
          )
        },
        CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
      )
    }
    return await callRuntimeResult(
      'clipboard.commitImageUpload',
      { uploadId },
      CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
    )
  } catch (error) {
    // Why: after chunked paste holds server-side state, release the bounded slot on failure rather than wait for TTL cleanup.
    await callRuntimeResult(
      'clipboard.abortImageUpload',
      { uploadId },
      CLIPBOARD_IMAGE_SAVE_TIMEOUT_MS
    ).catch(() => {})
    throw error
  }
}

export async function clipboardHasImage(): Promise<boolean | null> {
  if (!navigator.clipboard?.read) {
    return null
  }
  const items = await navigator.clipboard.read()
  return items.some((item) => clipboardFormatsIncludeImage(item.types))
}

export async function saveWebClipboardImageAsTempFile(args?: {
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
  agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
  forNativeChatDraft?: boolean
  forStructuredChat?: boolean
  eventImage?: Blob
  png?: Uint8Array
  /** The name `png` (an image Orca drew) is saved under, as on desktop. */
  fileName?: string
}) {
  if (!requireActiveEnvironmentOrNull()) {
    return null
  }
  // A drawn notes image passes the same whole-PNG, size and decoded-rows check as on desktop before
  // it is sent.
  if (args?.png && !(await generatedNoteImageRowsDecode(args.png))) {
    throw new Error('Notes image is not a PNG Orca can save.')
  }
  const rawPngBlob = args?.png
    ? new Blob([new Uint8Array(args.png)], { type: 'image/png' })
    : await readClipboardImagePngBlob(args?.eventImage)
  if (!rawPngBlob) {
    return null
  }
  // Only an image Orca drew keeps a name; a clipboard picture is named like any paste.
  const named =
    args?.png && args.fileName && /\.png$/i.test(args.fileName) ? args.fileName : undefined
  const pngBlob =
    rawPngBlob instanceof File
      ? new Blob([await rawPngBlob.arrayBuffer()], { type: 'image/png' })
      : rawPngBlob
  if (args?.forNativeChatDraft && args.forStructuredChat && !args.agentSessionAttachment) {
    return holdBrowserAttachmentFiles([
      new File([pngBlob], named ?? agentSessionPastedImageName(Date.now(), createBrowserUuid()), {
        type: 'image/png'
      })
    ])[0]
  }
  const contentBase64 = args?.png ? encodeBase64Bytes(args.png) : await blobToBase64(pngBlob)
  if (args?.agentSessionAttachment) {
    if (!args.runtimeEnvironmentId) {
      throw new Error('A chat attachment needs the server the chat runs on.')
    }
    const pairingRevision = captureRuntimeEnvironmentRequestRevision(
      args.runtimeEnvironmentId,
      args.agentSessionAttachment.expectedEnvironmentPairingRevision
    )
    const storedPath = await saveClipboardImageAsWebAgentSessionAttachment(
      contentBase64,
      {
        ...args.agentSessionAttachment,
        expectedEnvironmentPairingRevision: pairingRevision,
        environmentId: args.runtimeEnvironmentId
      },
      named
    )
    if (pairingRevision !== undefined) {
      seedCommittedAttachmentImageBlob({
        storedPath,
        blob: pngBlob,
        environmentId: args.runtimeEnvironmentId,
        pairingRevision
      })
    }
    return storedPath
  }
  return saveClipboardImageAsTempFileInRuntime(contentBase64, { ...args, fileName: named })
}
