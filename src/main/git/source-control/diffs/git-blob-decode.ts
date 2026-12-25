import { hasPdfHeader, isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { diskSignatureOfUtf8 } from '../../../filesystem/local-file-io/utf8-disk-signature'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'
import { isImageOrPdfPreviewPath } from './textconv-driver'
import type { GitBlobReadResult } from './git-blob-read'

export async function bufferToBlob(
  buffer: Buffer,
  filePath: string,
  options: GitDiffEncodingOptions | undefined,
  retainUtf8DiskSignature = false
): Promise<GitBlobReadResult> {
  // Encode previewable binaries for the renderer.
  const isPreviewableBinary = isImageOrPdfPreviewPath(filePath)
  // A PDF may hold no early NUL; only preview paths, so text starting with %PDF- stays text.
  const isBinary = isBinaryBuffer(buffer) || (isPreviewableBinary && hasPdfHeader(buffer))
  const inspectLegacy =
    options &&
    (options.guessFileEncoding !== false ||
      (options.fileEncoding && options.fileEncoding !== 'utf8'))
  const decoded = options
    ? ((await decodeGitDiffUtf16Text(
        buffer,
        options.fileEncoding,
        isBinary && !isPreviewableBinary
      )) ??
      (!isBinary && inspectLegacy ? await decodeLegacyGitDiffText(buffer, options) : undefined))
    : undefined
  if (decoded !== undefined) {
    return {
      content: decoded,
      isBinary: false,
      exists: true,
      // Saves compare original disk bytes, and oversized diffs won't need a signature.
      ...(retainUtf8DiskSignature ? { utf8DiskSignature: () => diskSignatureOfUtf8(buffer) } : {})
    }
  }
  return {
    content: isBinary
      ? isPreviewableBinary
        ? buffer.toString('base64')
        : ''
      : buffer.toString('utf-8'),
    isBinary,
    exists: true
  }
}
