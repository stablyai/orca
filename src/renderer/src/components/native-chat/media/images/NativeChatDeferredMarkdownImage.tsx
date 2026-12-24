import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { basename } from '@/lib/path'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatMovedImageGate } from './NativeChatMovedImageGate'
import { NativeChatMarkdownImage } from './NativeChatMarkdownImage'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext,
  nativeChatWorkspaceFilesContext
} from './native-chat-markdown-image-owner'
import {
  imageReservationStyle,
  nativeChatImageReservable,
  nativeChatImageReservationKey,
  readImageReservation
} from './native-chat-image-reservation'

type DeferredImageProps = { src?: string; alt?: string }

export function NativeChatDeferredMarkdownImage(props: DeferredImageProps): React.JSX.Element {
  return (
    <NativeChatMovedImageGate src={props.src} alt={props.alt}>
      <DeferredImage {...props} />
    </NativeChatMovedImageGate>
  )
}

/**
 * A reply can name hundreds of images. Each preview is a full component (lightbox, actions, lease),
 * so mounting them all at once stalls the row; mount each one the first time it nears the viewport.
 * It then stays mounted, so an open preview never loses its trigger while the transcript moves.
 */
function DeferredImage(props: DeferredImageProps): React.JSX.Element {
  const placeholderRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const sessionId = owner?.sessionId ?? null
  const runtimeContext = nativeChatWorkspaceFilesContext(owner)
  const pathBase = nativeChatImageFileLinkContext(owner)?.pathBase ?? ''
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
      className={snapshot?.dims ? 'my-3 block max-w-full' : 'my-3 block h-24'}
      style={snapshot?.dims ? imageReservationStyle(snapshot.dims) : undefined}
    />
  )
}
