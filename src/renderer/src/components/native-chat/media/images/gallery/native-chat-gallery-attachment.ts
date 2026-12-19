import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { classifyRemoteImageRefBlock } from '../../../../../../../shared/native-chat/media/remote-chat-image-url'
import { nativeChatImageLabel } from '../native-chat-image-label'
import {
  renderableImageSource,
  TRANSCRIPT_IMAGE_ACCESS,
  transcriptImageLocalRawSrc,
  type ImageRef
} from '../transcript-image-source'
import type { NativeChatGalleryImage } from './native-chat-image-gallery-context'

/** An attachment the gallery can show again later, read the same way its tile reads it. */
export function galleryAttachment(
  block: ImageRef,
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): NativeChatGalleryImage | null {
  const source = block.url?.trim() || block.path
  const label = nativeChatImageLabel(block)
  if (!source) {
    return null
  }
  const remote = classifyRemoteImageRefBlock(block)
  if (remote) {
    return { title: label, label, source: { kind: 'url', url: remote.url } }
  }
  if (renderableImageSource(source)) {
    return { title: label, label, source: { kind: 'url', url: source } }
  }
  const rawSrc = transcriptImageLocalRawSrc(block)
  return runtimeContext && rawSrc
    ? {
        title: label,
        label,
        source: {
          kind: 'local',
          rawSrc,
          filePath: block.path ?? source,
          connectionId: runtimeContext.connectionId,
          runtimeContext,
          access: TRANSCRIPT_IMAGE_ACCESS
        }
      }
    : null
}
