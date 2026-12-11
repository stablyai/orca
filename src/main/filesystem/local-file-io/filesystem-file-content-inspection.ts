import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension
} from '../../../shared/file-preview/file-preview-kind'
import { localLogFileIdentity } from '../../ai-vault/transcripts/local-log-tail-reader'
import { BINARY_PROBE_BYTES, isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import {
  decodeTextWithByteOrderMark,
  hasUtf16ByteOrderMark
} from '../../../shared/text/byte-order-mark'
import {
  fileTooLargeError,
  openLocalRegularFile,
  readImageFileSignature,
  readLocalFileBounded,
  readLocalFilePrefix
} from './local-regular-file-read'

// Monaco degrades features on large files; a 5MB cap would reject ordinary logs and JSON.
export const MAX_TEXT_FILE_SIZE = 50 * 1024 * 1024
export const MAX_PREVIEWABLE_BINARY_SIZE = 50 * 1024 * 1024

export type LocalFileContent = {
  mediaUrl?: string
  /** Bytes behind `mediaUrl`, for viewers that no longer see the content. */
  size?: number
  content: string
  isBinary: boolean
  isImage?: boolean
  mimeType?: string
  fileIdentity?: string
}

/** One open, one handle: the size check, binary probe and read all see the same regular file. */
export async function readLocalFileContent(
  filePath: string,
  options: {
    imageBySignature?: boolean
    /** Only the text editor asks for decoded UTF-16. Every other reader keeps the stored bytes, so
     *  an explorer undo, download or bot-home editor can never write the file back as UTF-8. */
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
    const sizeLimit = mimeType ? MAX_PREVIEWABLE_BINARY_SIZE : MAX_TEXT_FILE_SIZE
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
    // Probe large unknown binaries before allocating their whole body. A BOM-marked UTF-16 text
    // only passes when the caller replaces the file's bytes with UTF-8 text (the editor refuses
    // otherwise), so the default stays binary.
    if (stats.size > BINARY_PROBE_BYTES) {
      const probe = await readLocalFilePrefix(handle, BINARY_PROBE_BYTES)
      if (
        isBinaryBuffer(probe) &&
        !(options.decodeUtf16Bom === true && hasUtf16ByteOrderMark(probe))
      ) {
        return { content: '', isBinary: true }
      }
    }
    const buffer = await readLocalFileBounded(handle, sizeLimit, stats.size)
    if (options.decodeUtf16Bom === true) {
      const utf16 = hasUtf16ByteOrderMark(buffer) ? decodeTextWithByteOrderMark(buffer) : undefined
      if (utf16 !== undefined) {
        return { content: utf16, isBinary: false }
      }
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
    return {
      content: buffer.toString('utf8'),
      isBinary: false,
      fileIdentity: localLogFileIdentity(stats)
    }
  } finally {
    await handle.close()
  }
}
