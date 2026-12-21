import { extname } from 'node:path'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import {
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import {
  DOC_PREVIEW_MAX_BINARY_BYTES,
  openAuthorizedDocPreviewTarget,
  readAuthorizedDocPreviewFile
} from '../../../shared/document-preview/doc-preview-file-access'
import { IMAGE_FILE_MIME_TYPES } from '../../../shared/file-preview/image-mime-types'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  assertPreviewWithinTransportBudget,
  previewableBinaryByteLimit
} from '../../runtime/files/file-preview-budget'
import {
  tryReadOversizedPngThumbnailFromHandle,
  type readOversizedPngThumbnail
} from '../../media/oversized-png-thumbnail-client'
import { parseAgentSessionAttachmentStorePath } from './agent-session-attachment-references'

const NOT_AN_IMAGE = 'Not an attachment image'
const PREVIEW_TOO_LARGE = 'file_too_large'

function isTooLarge(error: unknown): boolean {
  return error instanceof Error && error.message === PREVIEW_TOO_LARGE
}

export async function readAttachmentPreview(
  rootDir: string,
  filePath: string,
  whenWritten: (filePath: string) => Promise<void>,
  maxContentBytes?: number,
  downscaleOversizedPng?: typeof readOversizedPngThumbnail
): Promise<RuntimeFilePreviewResult> {
  const expectedMimeType = IMAGE_FILE_MIME_TYPES[extname(filePath).toLowerCase()]
  if (!expectedMimeType || !parseAgentSessionAttachmentStorePath(rootDir, filePath)) {
    throw new Error(NOT_AN_IMAGE)
  }
  await whenWritten(filePath)
  const maxBinaryBytes =
    maxContentBytes === undefined
      ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
      : previewableBinaryByteLimit(maxContentBytes)
  if (expectedMimeType === 'image/png') {
    let opened: Awaited<ReturnType<typeof openAuthorizedDocPreviewTarget>>
    try {
      opened = await openAuthorizedDocPreviewTarget({
        boundaryPath: rootDir,
        entryPath: filePath,
        implicitRootPath: null,
        authorizedRootPaths: [],
        targetPath: filePath
      })
    } catch {
      throw new Error(NOT_AN_IMAGE)
    }
    const { handle, canonicalTarget, stats } = opened
    try {
      const thumbnail = await tryReadOversizedPngThumbnailFromHandle(
        handle,
        canonicalTarget,
        stats,
        DOC_PREVIEW_MAX_BINARY_BYTES,
        downscaleOversizedPng
      )
      if (thumbnail) {
        return assertPreviewWithinTransportBudget(
          {
            content: thumbnail.toString('base64'),
            isBinary: true,
            isImage: true,
            mimeType: 'image/png'
          },
          maxContentBytes
        )
      }
      const { buffer } = await readNodeFileHandleWithinLimit(
        handle,
        Math.min(maxBinaryBytes, DOC_PREVIEW_MAX_BINARY_BYTES)
      )
      return assertPreviewWithinTransportBudget(
        {
          content: buffer.toString('base64'),
          isBinary: true,
          isImage: true,
          mimeType: 'image/png'
        },
        maxContentBytes
      )
    } catch (error) {
      if (error instanceof NodeFileReadTooLargeError || isTooLarge(error)) {
        throw new Error(PREVIEW_TOO_LARGE)
      }
      throw new Error(NOT_AN_IMAGE)
    } finally {
      await handle.close()
    }
  }
  let read: Awaited<ReturnType<typeof readAuthorizedDocPreviewFile>>
  try {
    read = await readAuthorizedDocPreviewFile({
      boundaryPath: rootDir,
      entryPath: filePath,
      implicitRootPath: null,
      authorizedRootPaths: [],
      targetPath: filePath,
      maxTextBytes: 0,
      maxBinaryBytes
    })
  } catch (error) {
    // Uniform failures reveal nothing about unrelated server files.
    throw new Error(isTooLarge(error) ? PREVIEW_TOO_LARGE : NOT_AN_IMAGE)
  }
  if (!read.isBinary || !read.mimeType?.startsWith('image/')) {
    throw new Error(NOT_AN_IMAGE)
  }
  return assertPreviewWithinTransportBudget(
    { content: read.content, isBinary: true, isImage: true, mimeType: read.mimeType },
    maxContentBytes
  )
}
