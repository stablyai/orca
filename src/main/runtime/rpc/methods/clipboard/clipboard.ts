import { defineMethod, type RpcContext } from '../../core'
import { saveClipboardImageBufferAsTempFile } from '../../../../window/clipboard/clipboard-image-temp-file'
import { randomUUID } from 'node:crypto'
import { recordMobileClipboardImagePath } from '../../clipboard/mobile-clipboard-image-provenance'
import {
  AbortImageUpload,
  AppendImageUploadChunk,
  CommitImageUpload,
  SaveImageAsTempFile,
  StartImageUpload
} from '../../../../../shared/rpc-contract/clipboard/clipboard-params'
import type { ClipboardImageUploadSlot } from '../../../../../shared/clipboard/clipboard-image-chunk-upload'
import { decodeClipboardImageUpload } from './clipboard-image-upload-decoding'
export const CLIPBOARD_IMAGE_UPLOAD_MAX_CONCURRENT = 8
const CLIPBOARD_IMAGE_UPLOAD_TTL_MS = 5 * 60 * 1000
// Clients keep a few chunks in flight, so more early arrivals than this means a broken sender.
const CLIPBOARD_IMAGE_UPLOAD_MAX_EARLY_CHUNKS = 16

type ClipboardImageUpload = {
  expectedBase64Length: number
  connectionId?: string | null
  fileName?: string
  mobileClientId?: string
  chunks: string[]
  receivedBase64Length: number
  earlyChunks: Map<number, string>
  earlyBase64Length: number
  expiresAt: number
  ttlTimer: ReturnType<typeof setTimeout>
}

const clipboardImageUploads = new Map<string, ClipboardImageUpload>()

function pruneExpiredUploads(now = Date.now()): void {
  for (const [uploadId, upload] of clipboardImageUploads) {
    if (upload.expiresAt <= now) {
      deleteUpload(uploadId)
    }
  }
}

function scheduleUploadExpiry(uploadId: string): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    clipboardImageUploads.delete(uploadId)
  }, CLIPBOARD_IMAGE_UPLOAD_TTL_MS)
  if (typeof timer === 'object' && 'unref' in timer) {
    timer.unref()
  }
  return timer
}

function refreshUploadExpiry(uploadId: string, upload: ClipboardImageUpload): void {
  clearTimeout(upload.ttlTimer)
  upload.expiresAt = Date.now() + CLIPBOARD_IMAGE_UPLOAD_TTL_MS
  upload.ttlTimer = scheduleUploadExpiry(uploadId)
}

function deleteUpload(uploadId: string): void {
  const upload = clipboardImageUploads.get(uploadId)
  if (upload) {
    clearTimeout(upload.ttlTimer)
  }
  clipboardImageUploads.delete(uploadId)
}

function getUpload(uploadId: string): ClipboardImageUpload {
  pruneExpiredUploads()
  const upload = clipboardImageUploads.get(uploadId)
  if (!upload) {
    throw new Error('Clipboard image upload was not found')
  }
  return upload
}

function mobileClientId(ctx: RpcContext): string | undefined {
  if (ctx.clientKind !== 'mobile') {
    return undefined
  }
  const clientId = ctx.clientId?.trim()
  if (!clientId) {
    throw new Error('Clipboard image upload requires an authenticated mobile client')
  }
  return clientId
}

function assertMobileUploadOwner(
  upload: ClipboardImageUpload,
  ctx: RpcContext
): string | undefined {
  const clientId = mobileClientId(ctx)
  if (clientId && upload.mobileClientId !== clientId) {
    throw new Error('Clipboard image upload was not found')
  }
  return clientId
}

// Chunks sent in parallel can arrive out of order; hold early ones until the gap before them fills.
function appendUploadChunk(upload: ClipboardImageUpload, offset: number, chunk: string): void {
  if (offset < upload.receivedBase64Length || upload.earlyChunks.has(offset)) {
    throw new Error('Clipboard image chunk offset was already received')
  }
  if (
    offset + chunk.length > upload.expectedBase64Length ||
    upload.receivedBase64Length + upload.earlyBase64Length + chunk.length >
      upload.expectedBase64Length
  ) {
    throw new Error('Clipboard image upload exceeded expected size')
  }
  if (offset > upload.receivedBase64Length) {
    if (upload.earlyChunks.size >= CLIPBOARD_IMAGE_UPLOAD_MAX_EARLY_CHUNKS) {
      throw new Error('Clipboard image chunk offset is out of order')
    }
    upload.earlyChunks.set(offset, chunk)
    upload.earlyBase64Length += chunk.length
    return
  }
  upload.chunks.push(chunk)
  upload.receivedBase64Length += chunk.length
  let next = upload.earlyChunks.get(upload.receivedBase64Length)
  while (next !== undefined) {
    upload.earlyChunks.delete(upload.receivedBase64Length)
    upload.earlyBase64Length -= next.length
    upload.chunks.push(next)
    upload.receivedBase64Length += next.length
    next = upload.earlyChunks.get(upload.receivedBase64Length)
  }
}

export function claimClipboardImageUpload(uploadId: string, ctx: RpcContext): Buffer {
  const upload = getUpload(uploadId)
  assertMobileUploadOwner(upload, ctx)
  try {
    if (upload.receivedBase64Length !== upload.expectedBase64Length) {
      throw new Error('Clipboard image upload is incomplete')
    }
    return decodeClipboardImageUpload(upload.chunks)
  } finally {
    deleteUpload(uploadId)
  }
}

export const CLIPBOARD_METHODS = [
  defineMethod({
    name: 'clipboard.saveImageAsTempFile',
    permission: 'workspace',
    share: 'not-shared',
    params: SaveImageAsTempFile,
    handler: async (params, ctx) => {
      const clientId = mobileClientId(ctx)
      const path = await saveClipboardImageBufferAsTempFile(
        Buffer.from(params.contentBase64, 'base64'),
        {
          connectionId: params.connectionId
        }
      )
      if (clientId && !params.connectionId) {
        recordMobileClipboardImagePath(clientId, path)
      }
      return path
    }
  }),
  defineMethod({
    name: 'clipboard.startImageUpload',
    permission: 'workspace',
    share: 'not-shared',
    params: StartImageUpload,
    handler: (params, ctx) => {
      pruneExpiredUploads()
      if (clipboardImageUploads.size >= CLIPBOARD_IMAGE_UPLOAD_MAX_CONCURRENT) {
        throw new Error('Too many clipboard image uploads are in progress')
      }
      const uploadId = randomUUID()
      clipboardImageUploads.set(uploadId, {
        expectedBase64Length: params.expectedBase64Length,
        connectionId: params.connectionId,
        fileName: params.fileName,
        mobileClientId: mobileClientId(ctx),
        chunks: [],
        receivedBase64Length: 0,
        earlyChunks: new Map(),
        earlyBase64Length: 0,
        expiresAt: Date.now() + CLIPBOARD_IMAGE_UPLOAD_TTL_MS,
        ttlTimer: scheduleUploadExpiry(uploadId)
      })
      // Older hosts reply with only the id, so their clients keep sending one chunk at a time.
      return { uploadId, acceptsOutOfOrderChunks: true } satisfies ClipboardImageUploadSlot
    }
  }),
  defineMethod({
    name: 'clipboard.appendImageUploadChunk',
    permission: 'workspace',
    share: 'not-shared',
    params: AppendImageUploadChunk,
    handler: (params, ctx) => {
      const upload = getUpload(params.uploadId)
      assertMobileUploadOwner(upload, ctx)
      appendUploadChunk(upload, params.offset, params.contentBase64)
      refreshUploadExpiry(params.uploadId, upload)
      return { receivedBase64Length: upload.receivedBase64Length }
    }
  }),
  defineMethod({
    name: 'clipboard.commitImageUpload',
    permission: 'workspace',
    share: 'not-shared',
    params: CommitImageUpload,
    handler: async (params, ctx) => {
      const upload = getUpload(params.uploadId)
      const clientId = assertMobileUploadOwner(upload, ctx)
      try {
        if (upload.receivedBase64Length !== upload.expectedBase64Length) {
          throw new Error('Clipboard image upload is incomplete')
        }
        const path = await saveClipboardImageBufferAsTempFile(
          decodeClipboardImageUpload(upload.chunks),
          {
            connectionId: upload.connectionId,
            fileName: upload.fileName
          }
        )
        if (clientId && !upload.connectionId) {
          recordMobileClipboardImagePath(clientId, path)
        }
        return path
      } finally {
        // Release upload memory after failed SSH/filesystem commits rather than waiting for TTL.
        deleteUpload(params.uploadId)
      }
    }
  }),
  defineMethod({
    name: 'clipboard.abortImageUpload',
    permission: 'workspace',
    share: 'not-shared',
    params: AbortImageUpload,
    handler: (params, ctx) => {
      pruneExpiredUploads()
      const upload = clipboardImageUploads.get(params.uploadId)
      if (upload) {
        assertMobileUploadOwner(upload, ctx)
      }
      deleteUpload(params.uploadId)
      return { aborted: true }
    }
  })
]
