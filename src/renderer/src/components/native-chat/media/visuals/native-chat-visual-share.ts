// A shared visual must stand alone: its local images go in as data: URLs, read and checked on its host.

import { canonicalArtifactFilePath } from '@/lib/files/artifacts/file-artifact-source-key'
import { translate } from '@/i18n/i18n'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  ARTIFACT_MAX_CONTENT_BYTES,
  artifactContentByteLength,
  type ArtifactWriteRequest
} from '../../../../../../shared/artifacts/artifacts'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'
import {
  composeNativeChatVisualPage,
  readNativeChatVisualImages
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-image-loading'
import type { PreparedArtifactRequest } from '@/components/artifacts/artifact-publish-flow'
import { findNativeChatVisualImageRefs } from '../../../../../../shared/native-chat/visuals/native-chat-visual-images'
import {
  nativeChatVisualImageCall,
  nativeChatVisualImageLabels
} from './native-chat-visual-read-client'

// Room in the shared copy for placeholders standing in for images that don't fit.
const PLACEHOLDER_ROOM_BYTES = 512 * 1024

// Chat visuals use host-scoped image grants. Local HTML files have a separate public-file review.
export async function withSharedVisualImages(
  request: ArtifactWriteRequest,
  file: { target: RuntimeClientTarget; path: string; sessionId?: string }
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const address = chatScratchFileAddress(file.path)
  if (
    request.contentType === 'text/html' &&
    !address &&
    file.target.kind === 'local' &&
    !file.sessionId &&
    !/^[\\/]{2}/.test(file.path) &&
    request.sourceKey === canonicalArtifactFilePath(file.path)
  ) {
    const { prepareLocalHtmlArtifact } = await import('@/components/artifacts/local-html-artifact')
    return prepareLocalHtmlArtifact(request, request.sourceKey)
  }
  // Visuals sit directly in the folder; their relative names resolve there.
  if (request.contentType !== 'text/html' || !address || /[\\/]/.test(address.relativePath)) {
    return request
  }
  const room =
    ARTIFACT_MAX_CONTENT_BYTES - artifactContentByteLength(request.content) - PLACEHOLDER_ROOM_BYTES
  const images = await readNativeChatVisualImages({
    html: request.content,
    // Only the chat's own files go into a published copy, whatever the page names.
    call: nativeChatVisualImageCall(
      file.target,
      file.sessionId
        ? { sessionId: file.sessionId, sharedCopy: true }
        : { scratchFolder: address.worktreeSelector, sharedCopy: true }
    ),
    previous: () => undefined,
    wanted: () => true,
    // A data: URL spends 4 characters per 3 bytes.
    maxBytes: Math.max(0, Math.floor((room / 4) * 3))
  })
  if (images === 'abandoned') {
    return request
  }
  const content = composeNativeChatVisualPage(
    request.content,
    images,
    nativeChatVisualImageLabels()
  )
  // Past the per-page count nothing was read, so those count as left out too.
  const left = [
    ...new Set(findNativeChatVisualImageRefs(request.content).map((ref) => ref.src))
  ].filter((src) => images.reads.get(src)?.ok !== true)
  if (left.length === 0) {
    return { ...request, content }
  }
  const names = left.map((src) => getRuntimePathBasename(src) || src).join(', ')
  return {
    request: { ...request, content },
    notice: translate(
      'components.native-chat.visualShareImagesLeftOut',
      'Some images can’t go in the shared copy and will show as placeholders: {{names}}',
      { names }
    )
  }
}
