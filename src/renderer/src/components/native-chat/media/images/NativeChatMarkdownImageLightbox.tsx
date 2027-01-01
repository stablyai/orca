import type { ReactNode, RefObject } from 'react'
import { NativeChatMediaViewer } from '../notes/NativeChatMediaViewer'
import type { NativeChatNotesSource } from '../notes/native-chat-media-notes'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from './native-chat-image-copy'
import { NativeChatImageUnavailable } from './NativeChatImageUnavailable'

/** The annotating viewer behind an inline Markdown image: the same viewer a message's image tiles open. */
export function NativeChatMarkdownImageLightbox({
  open,
  onOpenChange,
  src,
  copySrc,
  imageKey,
  imageFailed,
  onRetryImage,
  title,
  source,
  opener,
  annotatable,
  startAnnotating,
  closeThenRef,
  toolbarActions,
  onCloseAutoFocus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | undefined
  copySrc: string | undefined
  imageKey: string
  imageFailed: boolean
  onRetryImage: () => void
  title: string
  source: NativeChatNotesSource
  opener: RefObject<HTMLButtonElement | null>
  annotatable: boolean
  startAnnotating: boolean
  /** Receives the viewer's guarded close, so File/Link actions run after notes are handed off. */
  closeThenRef: RefObject<((then: () => void) => void) | null>
  /** Download and File/Link actions, as the Markdown preview offers them. */
  toolbarActions: ReactNode
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  return (
    <NativeChatMediaViewer
      open={open}
      onOpenChange={onOpenChange}
      src={src ?? null}
      validatedSrc={src}
      imageKey={imageKey}
      imageFailed={imageFailed}
      onRetryImage={onRetryImage}
      title={title}
      source={source}
      opener={opener}
      annotatable={annotatable}
      startAnnotating={startAnnotating}
      closeThenRef={closeThenRef}
      copySrc={copyableNativeChatImageSrc(copySrc)}
      onInteractOutside={keepPreviewOpenForChatMenu}
      onCloseAutoFocus={onCloseAutoFocus}
      fallback={<NativeChatImageUnavailable />}
      toolbarActions={toolbarActions}
    />
  )
}
