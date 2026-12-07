import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import { blobUrlCache, cacheLocalImageBlob } from './local-image-src-cache'
import { getLocalImageCacheKey, type LocalImageRuntimeContext } from './local-image-src-path'

/** Pre-populate the immutable preview cache from local bytes the uploader already holds, so neither
 *  the composer chip nor the transcript needs to download the image back from the paired server. */
export function seedCommittedAttachmentImageBlob(args: {
  storedPath: string
  blob: Blob
  runtimeContext: LocalImageRuntimeContext
  access: LocalFileAccess
}): void {
  if (!isCommittedAgentSessionAttachmentPath(args.storedPath) || args.blob.size === 0) {
    return
  }
  const cacheKey = getLocalImageCacheKey(args.storedPath, null, args.runtimeContext, args.access)
  if (blobUrlCache.has(cacheKey)) {
    return
  }
  const url = URL.createObjectURL(args.blob)
  cacheLocalImageBlob(cacheKey, url, args.blob.size)
}
