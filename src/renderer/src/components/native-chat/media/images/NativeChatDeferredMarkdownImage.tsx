import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatImageSpacer } from './NativeChatImageSpacer'
import { NativeChatMarkdownImage } from './NativeChatMarkdownImage'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatTranscriptFileLinkContext,
  nativeChatTranscriptFilesContext
} from './native-chat-markdown-image-owner'
import {
  nativeChatImageReservable,
  nativeChatImageReservationKey,
  readImageReservation
} from './native-chat-image-reservation'

type MarkdownImageProps = { src?: string; alt?: string }

export function NativeChatDeferredMarkdownImage(props: MarkdownImageProps): React.JSX.Element {
  return (
    // Copy as Markdown reads the source here: a deferred or gated image has no <img>.
    <span
      className="contents"
      data-markdown-image-src={props.src}
      data-markdown-image-alt={props.alt}
    >
      <DeferredImage {...props} />
    </span>
  )
}

/**
 * A reply can name hundreds of images. Each preview is a full component (lightbox, actions, lease),
 * so mounting them all at once stalls the row; mount each one the first time it nears the viewport.
 * It then stays mounted, so an open preview never loses its trigger while the transcript moves.
 */
function DeferredImage(props: MarkdownImageProps): React.JSX.Element {
  const placeholderRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const sessionId = owner?.sessionId ?? null
  const runtimeContext = nativeChatTranscriptFilesContext(owner)
  const pathBase = nativeChatTranscriptFileLinkContext(owner)?.pathBase ?? ''
  const key = useMemo(
    () => nativeChatImageReservationKey({ rawSrc: props.src, sessionId, runtimeContext, pathBase }),
    [props.src, sessionId, runtimeContext, pathBase]
  )
  // Keep the size this placeholder drew, so an eviction before the preview mounts cannot drop it.
  const readSnapshot = () =>
    key
      ? { key, dims: nativeChatImageReservable(props.src) ? readImageReservation(key) : undefined }
      : undefined
  const [snapshot, setSnapshot] = useState(readSnapshot)
  if ((snapshot?.key ?? null) !== key) {
    setSnapshot(readSnapshot())
  }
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
    return <NativeChatMarkdownImage {...props} reservation={snapshot} />
  }
  const route = routeNativeChatHref(props.src)
  // Screen readers still meet the image by name before it mounts.
  const label = props.alt?.trim() || (route.kind === 'file' ? basename(route.pathText) : '')
  return (
    // A remembered image holds its final box; otherwise roughly a thumbnail's height.
    <span
      ref={placeholderRef}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      className={cn(
        'my-3 block',
        snapshot?.dims ? 'w-fit max-w-full' : 'h-24',
        snapshot && nativeChatImageReservable(props.src) && 'palette-skeleton-static rounded-md'
      )}
    >
      {snapshot?.dims ? <NativeChatImageSpacer {...snapshot.dims} /> : null}
    </span>
  )
}
