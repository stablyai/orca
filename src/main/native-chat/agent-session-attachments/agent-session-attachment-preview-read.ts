// Image preview reads confined to the agent-session attachment store.

import { extname } from 'node:path'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import { readAuthorizedDocPreviewFile } from '../../../shared/document-preview/doc-preview-file-access'
import { IMAGE_FILE_MIME_TYPES } from '../../../shared/file-preview/image-mime-types'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  assertPreviewWithinTransportBudget,
  previewableBinaryByteLimit
} from '../../runtime/files/file-preview-budget'
import { parseAgentSessionAttachmentStorePath } from './agent-session-attachment-references'

const NOT_AN_IMAGE = 'Not an attachment image'
const PREVIEW_TOO_LARGE = 'file_too_large'

function isTooLarge(error: unknown): boolean {
  return error instanceof Error && error.message === PREVIEW_TOO_LARGE
}

export async function readAttachmentImagePreview(
  rootDir: string,
  filePath: string,
  whenWritten: (filePath: string) => Promise<void>,
  maxContentBytes?: number
): Promise<RuntimeFilePreviewResult> {
  if (
    !IMAGE_FILE_MIME_TYPES[extname(filePath).toLowerCase()] ||
    !parseAgentSessionAttachmentStorePath(rootDir, filePath)
  ) {
    throw new Error(NOT_AN_IMAGE)
  }
  await whenWritten(filePath)
  let read: Awaited<ReturnType<typeof readAuthorizedDocPreviewFile>>
  try {
    read = await readAuthorizedDocPreviewFile({
      boundaryPath: rootDir,
      entryPath: filePath,
      implicitRootPath: null,
      authorizedRootPaths: [],
      targetPath: filePath,
      maxTextBytes: 0,
      maxBinaryBytes:
        maxContentBytes === undefined
          ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
          : previewableBinaryByteLimit(maxContentBytes)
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
