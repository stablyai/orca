import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  readRuntimeFileChunk,
  readRuntimeFileRange
} from '@/runtime/files/reads/runtime-file-range-client'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '#shared/file-content/image-file-signature'
import { filePreviewExtension } from '#shared/file-preview/file-preview-kind'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'

class AttachmentReadTimeout extends Error {}

// A stalled UNC read shares the batch deadline. Preserve the original error for missing files.
export async function readBeforeDeadline<T>(
  deadline: number | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (deadline === undefined) {
    return read()
  }
  const remaining = deadline - performance.now()
  const result =
    remaining > 0
      ? await withTimeout(
          read().then(
            (value) => ({ value }),
            (error: unknown) => ({ error })
          ),
          remaining,
          null
        )
      : null
  if (!result) {
    throw new AttachmentReadTimeout('WSL attachment read timed out')
  }
  if ('error' in result) {
    throw result.error
  }
  return result.value
}

// Metadata can be visible even when opening the document is denied.
export async function isWslDocument(
  filePath: string,
  size: number,
  deadline: number | undefined
): Promise<boolean> {
  const source = { target: { kind: 'local' as const }, filePath, access: userNamedFileAccess() }
  if (!size || filePreviewExtension(filePath)) {
    await readBeforeDeadline(deadline, () => readRuntimeFileChunk(source, null, 0, 1))
    return true
  }
  // The uploader also recognizes images dropped without an extension.
  const signature = new Uint8Array(Math.min(size, IMAGE_SIGNATURE_BYTES))
  let offset = 0
  while (offset < signature.length) {
    const bytes = await readBeforeDeadline(deadline, () =>
      readRuntimeFileRange(source, offset, signature.length - offset)
    )
    signature.set(bytes, offset)
    offset += bytes.length
  }
  return detectImageFileSignature(signature) === null
}

export function readRefusalKind(error: unknown): 'timed-out' | 'missing' | 'permission-denied' {
  if (error instanceof AttachmentReadTimeout) {
    return 'timed-out'
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /\bENOENT\b|no such file/i.test(message) ? 'missing' : 'permission-denied'
}
