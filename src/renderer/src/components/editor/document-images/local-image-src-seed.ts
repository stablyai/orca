import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import { agentInlineImageMimeType } from '../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { blobUrlCache, cacheLocalImageBlob, localImageBlobFits } from './local-image-src-cache'
import { getLocalImageSrcCacheKey, localImagePathToSrc } from './local-image-src-path'

/** Seed `blobUrlCache` with locally held image bytes just uploaded to a paired host's immutable attachment store. */
export function seedCommittedAttachmentImageBlob(args: {
  storedPath: string
  blob: Blob
  environmentId: string
  pairingRevision: number
}): boolean {
  const { storedPath, blob, environmentId, pairingRevision } = args
  if (!isCommittedAgentSessionAttachmentPath(storedPath) || blob.size === 0) {
    return false
  }
  const mimeType = agentInlineImageMimeType(storedPath)
  if (!mimeType) {
    return false
  }
  const cacheKey = getLocalImageSrcCacheKey(
    localImagePathToSrc(storedPath),
    storedPath,
    null,
    {
      target: { kind: 'environment', environmentId },
      worktreeId: null,
      worktreePath: null,
      expectedEnvironmentPairingRevision: pairingRevision
    },
    chatImageAccess()
  )
  if (!cacheKey) {
    return false
  }
  if (blobUrlCache.has(cacheKey)) {
    return true
  }
  if (!localImageBlobFits(cacheKey, blob.size)) {
    return false
  }
  const typedBlob = blob.type === mimeType ? blob : blob.slice(0, blob.size, mimeType)
  const url = URL.createObjectURL(typedBlob)
  return cacheLocalImageBlob(cacheKey, url, typedBlob.size)
}
