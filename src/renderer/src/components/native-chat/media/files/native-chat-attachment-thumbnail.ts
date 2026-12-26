import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { attachmentBase64Ranges } from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextBytes } from '../../../../../../shared/attachment-text/attachment-text-source'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import { assertRasterImagePreviewWithinLimits } from '../../../../../../shared/file-preview/raster-image-preview-limits'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'

/** Larger files keep a plain card: a thumbnail is not worth reading that much from a paired host. */
export const NATIVE_CHAT_THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024
const THUMBNAIL_WIDTH = 288
const CACHE_LIMIT = 24

// Cards remount as the transcript virtualizes; keep recent pictures so scrolling back costs no read.
const cache = new Map<string, Promise<string>>()

export function nativeChatThumbnailKind(path: string): 'image' | 'pdf' | null {
  const kind = filePreviewForPath(path)?.kind
  return kind === 'image' || kind === 'pdf' ? kind : null
}

async function load(path: string, target: RuntimeClientTarget | null): Promise<string> {
  const kind = nativeChatThumbnailKind(path)
  const preview = filePreviewForPath(path)
  if (!kind || !preview) {
    throw new Error('No thumbnail for this file')
  }
  const read = createChatAttachmentReader(target, undefined, undefined, true)
  const ranges: string[] = []
  const parts: Uint8Array<ArrayBuffer>[] = []
  for await (const range of attachmentBase64Ranges(
    (request) => read(request),
    path,
    NATIVE_CHAT_THUMBNAIL_MAX_BYTES
  )) {
    ranges.push(range.base64)
    // Decoding a whole large file at once overflows the stack.
    parts.push(attachmentTextBytes(range.base64))
  }
  const bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
  if (kind === 'image') {
    // A small file can still declare a picture too large to decode.
    assertRasterImagePreviewWithinLimits(bytes, preview.mimeType)
    // A data URL needs no release, so evicting it from the cache can never break a card showing it.
    return `data:${preview.mimeType};base64,${ranges.join('')}`
  }
  const { renderPdfFirstPage } = await import('./native-chat-pdf-first-page')
  return renderPdfFirstPage(bytes, THUMBNAIL_WIDTH)
}

/** A picture of a stored chat attachment: the image itself, or a PDF's first page. */
export function loadNativeChatAttachmentThumbnail(
  path: string,
  target: RuntimeClientTarget | null
): Promise<string> {
  const key = JSON.stringify([path, target])
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const loading = load(path, target)
  cache.set(key, loading)
  // A newer load may have replaced an evicted one under the same key; only drop this one.
  loading.catch(() => cache.get(key) === loading && cache.delete(key))
  for (const oldest of cache.keys()) {
    if (cache.size <= CACHE_LIMIT) {
      break
    }
    cache.delete(oldest)
  }
  return loading
}
