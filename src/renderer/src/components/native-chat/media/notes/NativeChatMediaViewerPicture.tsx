import { useLayoutEffect } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatMediaMarks } from './NativeChatMediaMarks'
import { NativeChatMediaImageLoader } from './NativeChatMediaViewerChrome'
import type { NativeChatMediaLoaded } from './native-chat-notes-handoff'
import type { NativeChatMediaNote, NativeChatNoteMark } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { NativeChatVideoPlayer } from './video/use-native-chat-video-player'

/** The media as laid out by the viewport: the image or the video, with the numbered marks over it.
 *  A video's marks show only on their own frame and hide while a frame is captured. */
/** The video element's look. While a frame is captured it has square corners and no shadow: the
 *  capture reads its whole box, and a rounded corner would send the backdrop behind it. */
export function nativeChatVideoElementClass(capturing: boolean): string {
  return cn(
    'pointer-events-none size-full object-contain',
    capturing ? 'rounded-none' : 'rounded-md shadow-floating'
  )
}

// A refocus can retire the URL while only Undo or Redo still needs it.
function NoteImageLease({ src }: { src: string }): null {
  useLayoutEffect(() => holdLocalImageUrl(src), [src])
  return null
}

export function NativeChatMediaViewerPicture({
  kind,
  src,
  title,
  broken,
  view,
  className,
  videoRef,
  videoProps,
  layerRef,
  capturing,
  onShownFrame,
  editor,
  annotating,
  onPlace,
  onOpenNote,
  imageLoadedSrc,
  onImageLoaded,
  onImageError,
  fallback,
  loadingFallback
}: {
  kind: 'image' | 'video'
  src: string | null
  title: string
  broken: boolean
  /** Where the viewport lays the media out; null until it can. */
  view: {
    size: { width: number; height: number }
    scale: number
    offset: { x: number; y: number }
  } | null
  className?: string | false
  videoRef: NativeChatVideoPlayer['videoRef']
  videoProps: NativeChatVideoPlayer['videoProps']
  /** The element covering exactly the picture: the marks layer a frame capture measures. */
  layerRef: React.RefObject<HTMLDivElement | null>
  /** A frame is being captured: the marks are hidden so they aren't in it. */
  capturing: boolean
  /** A video's notes that are on the frame shown. */
  onShownFrame: <T extends NativeChatMediaNote>(list: readonly T[]) => T[]
  editor: NativeChatNotesEditor
  annotating: boolean
  onPlace: (mark: NativeChatNoteMark) => void
  onOpenNote: (id: string) => void
  /** The image source already read, so it isn't loaded again. */
  imageLoadedSrc: string | null
  onImageLoaded: (loaded: NativeChatMediaLoaded & { src: string }) => void
  onImageError: () => void
  fallback?: React.ReactNode
  loadingFallback?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const isVideo = kind === 'video'
  const shown = isVideo ? (broken ? null : src) : imageLoadedSrc
  const laidOut = Boolean(shown && view)
  const style: React.CSSProperties = view
    ? {
        width: view.size.width * view.scale,
        height: view.size.height * view.scale,
        transform: `translate(${view.offset.x}px, ${view.offset.y}px)`
      }
    : { width: 1, height: 1, visibility: 'hidden' }
  const { notes, pending } = editor
  const shownPending = pending && (!isVideo || onShownFrame([pending]).length > 0) ? pending : null
  return (
    <>
      {editor.imageSources.map((url) =>
        url.startsWith('blob:') ? <NoteImageLease key={url} src={url} /> : null
      )}
      {/* A video's element reads its own size, so it is mounted (unseen) before it is laid out. */}
      {(laidOut || isVideo) && shown ? (
        <div className={cn('absolute top-0 left-0', className)} style={style}>
          {isVideo ? (
            <video
              ref={videoRef}
              src={shown}
              preload="metadata"
              playsInline
              aria-label={title}
              {...videoProps}
              className={nativeChatVideoElementClass(capturing)}
            />
          ) : (
            <img
              src={shown}
              alt={title}
              draggable={false}
              className="pointer-events-none size-full select-none rounded-md shadow-floating ring-1 ring-black/10 dark:ring-white/10"
            />
          )}
          <div ref={layerRef} className="absolute inset-0">
            {laidOut && !capturing ? (
              <NativeChatMediaMarks
                notes={isVideo ? onShownFrame(notes) : notes}
                pending={shownPending}
                selectedId={editor.editing?.id ?? pending?.id ?? null}
                annotating={annotating}
                onPlace={onPlace}
                onOpen={onOpenNote}
                onMove={editor.move}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {!isVideo && src && imageLoadedSrc !== src && !broken ? (
        <NativeChatMediaImageLoader
          key={src}
          src={src}
          onLoaded={({ size, image }) =>
            onImageLoaded({ src, size, frame: async () => ({ image, ...size }) })
          }
          onError={onImageError}
        />
      ) : null}
      {/* A download takes a while; an in-memory image shows within a frame, so nothing flashes. */}
      {!isVideo && !broken && src && imageLoadedSrc !== src && /^https?:/i.test(src) ? (
        <div className="absolute inset-0 flex items-center justify-center">{loadingFallback}</div>
      ) : null}
      {!laidOut && (isVideo || !src || broken) ? (
        <div className="flex size-full items-center justify-center">
          {isVideo && broken ? (
            <span className="text-sm text-media-canvas-foreground">
              {t(
                'components.native-chat.notes.videoUnavailable',
                'This video can’t be played here.'
              )}
            </span>
          ) : (
            fallback
          )}
        </div>
      ) : null}
    </>
  )
}
