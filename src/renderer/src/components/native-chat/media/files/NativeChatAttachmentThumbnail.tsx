import { useContext, useEffect, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  loadNativeChatAttachmentThumbnail,
  nativeChatThumbnailKind
} from './native-chat-attachment-thumbnail'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { cn } from '@/lib/class-names'

/** Fills its card's picture area; stays empty while loading or when the file can't be drawn. */
export function NativeChatAttachmentThumbnail({
  path,
  target,
  onUnavailable
}: {
  path: string
  target: RuntimeClientTarget | null
  /** The file can't be drawn (too large, unreadable, not a picture): the card drops its picture area. */
  onUnavailable: () => void
}): React.JSX.Element | null {
  const key = JSON.stringify([path, target])
  const [picture, setPicture] = useState<{ key: string; url: string } | null>(null)
  const visible = useContext(NativeChatMarkdownImageOwnerContext)?.isVisible ?? true
  useEffect(() => {
    // A pane being prepared must not read files before it shows.
    if (!visible) {
      return
    }
    let live = true
    // A new but equal target re-runs this as a cache hit, and the same picture sets no state.
    loadNativeChatAttachmentThumbnail(path, target).then(
      (url) =>
        live &&
        setPicture((shown) => (shown?.key === key && shown.url === url ? shown : { key, url })),
      () => live && onUnavailable()
    )
    return () => {
      live = false
    }
  }, [key, path, target, visible, onUnavailable])
  return picture?.key === key ? (
    <img
      src={picture.url}
      alt=""
      draggable={false}
      onError={onUnavailable}
      // A PDF page is white paper; a picture keeps its own background.
      className={cn(
        'size-full object-cover',
        nativeChatThumbnailKind(path) === 'pdf' && 'bg-white object-top'
      )}
    />
  ) : null
}
