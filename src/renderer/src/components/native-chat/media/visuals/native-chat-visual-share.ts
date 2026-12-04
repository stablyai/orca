// A shared visual must stand alone: its local images go in as data: URLs, read and checked on its host.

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
import {
  nativeChatVisualImageCall,
  nativeChatVisualImageLabels
} from './native-chat-visual-read-client'

// Room in the shared copy for placeholders standing in for images that don't fit.
const PLACEHOLDER_ROOM_BYTES = 512 * 1024

/**
 * The request with a chat visual's images filled in, for an HTML file in a chat's scratch folder;
 * anything else unchanged. Images left out show as placeholders, and the notice says so before
 * anything is published.
 */
export async function withSharedVisualImages(
  request: ArtifactWriteRequest,
  file: { target: RuntimeClientTarget; path: string }
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const address = chatScratchFileAddress(file.path)
  if (request.contentType !== 'text/html' || !address) {
    return request
  }
  const room =
    ARTIFACT_MAX_CONTENT_BYTES - artifactContentByteLength(request.content) - PLACEHOLDER_ROOM_BYTES
  const images = await readNativeChatVisualImages({
    html: request.content,
    call: nativeChatVisualImageCall(file.target, { scratchFolder: address.worktreeSelector }),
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
  const left = [...images.reads].filter(([, read]) => !read.ok).map(([src]) => src)
  if (left.length === 0) {
    return { ...request, content }
  }
  const names = left.map((src) => getRuntimePathBasename(src) || src).join(', ')
  return {
    request: { ...request, content },
    notice: translate(
      'components.native-chat.visualShareImagesLeftOut',
      '{{count}} images can’t go in the shared copy and will show as placeholders: {{names}}',
      { count: left.length, names }
    )
  }
}
