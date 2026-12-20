import { useEffect, useRef, useState } from 'react'
import { basename } from '@/lib/path'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatMarkdownImage } from './NativeChatMarkdownImage'
import { nativeChatMediaPath } from '../../../../../../shared/native-chat/media/native-chat-inline-media'
import { NativeChatInlineMedia } from '../player/NativeChatInlineMedia'
import { observeTranscriptVisibility } from './native-chat-image-visibility'

type MarkdownImageProps = { src?: string; alt?: string }

/** Markdown image syntax, and links to files the chat shows, reach here for audio and video too. */
export function NativeChatDeferredMarkdownImage(props: MarkdownImageProps): React.JSX.Element {
  return props.src && nativeChatMediaPath(props.src) ? (
    <NativeChatInlineMedia key={props.src} href={props.src} title={props.alt} />
  ) : (
    <DeferredMarkdownImage {...props} />
  )
}

/**
 * A reply can name hundreds of images. Each preview is a full component (lightbox, actions, lease),
 * so mounting them all at once stalls the row; mount each one the first time it nears the viewport.
 * It then stays mounted, so an open preview never loses its trigger while the transcript moves.
 */
function DeferredMarkdownImage(props: MarkdownImageProps): React.JSX.Element {
  const placeholderRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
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
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className="my-3 block h-24"
    />
  )
}
