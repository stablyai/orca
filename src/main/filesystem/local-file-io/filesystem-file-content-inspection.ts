import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension
} from '#shared/file-preview/file-preview-kind'
import { localLogFileIdentity } from './local-log-tail-reader'
import { BINARY_PROBE_BYTES, isBinaryBuffer } from '#shared/file-preview/binary-buffer'
import { MAX_NOTEBOOK_FILE_BYTES } from '#shared/editor/notebooks/notebook-size-limits'
import { PREVIEW_IMAGE_MAX_BYTES } from '#shared/file-preview/preview-range-read-limit'
import type { LocalFileContent } from '#shared/file-content/local-file-content'
import { hasUtf16ByteOrderMark } from '#shared/text/byte-order-mark'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'
import { diskSignatureOfUtf16Text, readUtf16Text } from './utf16-disk-signature'
import {
  fileTooLargeError,
  openLocalRegularFile,
  readImageFileSignature,
  readLocalFileBounded,
  readLocalFilePrefix
} from './local-regular-file-read'

// Monaco degrades features on large files; a 5MB cap would reject ordinary logs and JSON.
export const MAX_TEXT_FILE_SIZE = 50 * 1024 * 1024
export const MAX_PREVIEWABLE_BINARY_SIZE = PREVIEW_IMAGE_MAX_BYTES

/** One open, one handle: the size check, binary probe and read all see the same regular file. */
export async function readLocalFileContent(
  filePath: string,
  options: {
    imageBySignature?: boolean
    notebookLimit?: boolean
    /** Editor only: other readers can write what they read back as UTF-8. */
    decodeUtf16Bom?: boolean
  } = {}
): Promise<LocalFileContent> {
  const { handle, stats } = await openLocalRegularFile(filePath)
  try {
    const extension = filePreviewExtension(filePath)
    const mimeType =
      IMAGE_AND_PDF_PREVIEW_MIME_TYPES[extension] ??
      (options.imageBySignature && extension === ''
        ? (await readImageFileSignature(handle))?.mimeType
        : undefined)
    const sizeLimit = mimeType
      ? MAX_PREVIEWABLE_BINARY_SIZE
      : options.notebookLimit && extension === '.ipynb'
        ? MAX_NOTEBOOK_FILE_BYTES
        : MAX_TEXT_FILE_SIZE
    // Binaries skip the text limit: bytes custom editors page them under their own cap.
    if (!mimeType && stats.size > BINARY_PROBE_BYTES) {
      const probe = await readLocalFilePrefix(handle, BINARY_PROBE_BYTES)
      if (isBinaryBuffer(probe) && !(options.decodeUtf16Bom && hasUtf16ByteOrderMark(probe))) {
        return { content: '', isBinary: true }
      }
    }
    if (stats.size > sizeLimit) {
      throw fileTooLargeError(stats.size, sizeLimit)
    }
    if (mimeType) {
      const buffer = await readLocalFileBounded(handle, sizeLimit, stats.size)
      return {
        content: buffer.toString('base64'),
        isBinary: true,
        // Existing renderer preview selection uses isImage for PDFs as well.
        isImage: true,
        mimeType
      }
    }
    const buffer = await readLocalFileBounded(handle, sizeLimit, stats.size)
    const utf16 = options.decodeUtf16Bom ? await readUtf16Text(buffer) : undefined
    if (utf16) {
      return { ...utf16, isBinary: false }
    }
    if (isBinaryBuffer(buffer)) {
      return { content: '', isBinary: true }
    }
    return { content: buffer.toString('utf-8'), isBinary: false }
  } finally {
    await handle.close()
  }
}

export async function readLocalLogSnapshot(filePath: string): Promise<LocalFileContent> {
  const { handle, stats } = await openLocalRegularFile(filePath)
  try {
    if (stats.size > MAX_TEXT_FILE_SIZE) {
      throw fileTooLargeError(stats.size, MAX_TEXT_FILE_SIZE)
    }
    const buffer = await readLocalFileBounded(handle, MAX_TEXT_FILE_SIZE, stats.size)
    if (isBinaryBuffer(buffer)) {
      return { content: '', isBinary: true }
    }
    const contentByteLength = buffer.lastIndexOf('\n') + 1
    const diskSignature =
      (await diskSignatureOfUtf16Text(buffer)) ??
      (contentByteLength < buffer.length ? await diskSignatureOfUtf8(buffer) : undefined)
    return {
      content: buffer.toString('utf8', 0, contentByteLength),
      isBinary: false,
      fileIdentity: localLogFileIdentity(stats),
      contentByteLength,
      diskSignature
    }
  } finally {
    await handle.close()
  }
}
