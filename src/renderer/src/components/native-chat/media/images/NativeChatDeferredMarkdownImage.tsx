import { useContext, useEffect, useRef, useState } from 'react'
import { basename } from '@/lib/path'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatMarkdownImage } from './NativeChatMarkdownImage'
import { NativeChatMarkdownImageOwnerContext } from './native-chat-markdown-image-owner'
import {
  NativeChatGalleryMessageContext,
  useNativeChatGalleryRecord
} from './gallery/native-chat-image-gallery-context'
import { galleryMarkdownImage } from './gallery/native-chat-gallery-history'
import { observeTranscriptVisibility } from './native-chat-image-visibility'

/**
 * A reply can name hundreds of images. Each preview is a full component (lightbox, actions, lease),
 * so mounting them all at once stalls the row; mount each one the first time it nears the viewport.
 * It then stays mounted, so an open preview never loses its trigger while the transcript moves.
 */
export function NativeChatDeferredMarkdownImage(props: {
  src?: string
  alt?: string
}): React.JSX.Element {
  const placeholderRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const messageId = useContext(NativeChatGalleryMessageContext)
  const image =
    !near && props.src && owner && messageId ? galleryMarkdownImage(props.src, owner) : null
  const gallery = useNativeChatGalleryRecord(
    placeholderRef,
    image && messageId
      ? {
          kind: 'image',
          messageId,
          near: false,
          ready: false,
          image: props.alt ? { ...image, title: props.alt } : image
        }
      : null
  )
  useEffect(() => {
    const element = placeholderRef.current
    if (!element) {
      return
    }
    return observeTranscriptVisibility(element, (nextNear) => {
      if (nextNear) {
        setNear(true)
      }
    })
  }, [near])
  if (near) {
    return <NativeChatMarkdownImage {...props} />
  }
  const route = routeNativeChatHref(props.src)
  // Screen readers still meet the image by name before it mounts.
  const label = props.alt?.trim() || (route.kind === 'file' ? basename(route.pathText) : '')
  return (
    // Roughly a thumbnail's height, so content below moves little when previews mount.
    <span
      ref={placeholderRef}
      data-native-chat-gallery-item={gallery ? '' : undefined}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className="my-3 block h-24"
    />
  )
}
