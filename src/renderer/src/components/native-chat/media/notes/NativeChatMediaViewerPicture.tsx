import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatMediaMarks } from './NativeChatMediaMarks'
import { NativeChatMediaImageLoader } from './NativeChatMediaViewerChrome'
import type { NativeChatMediaLoaded } from './native-chat-notes-handoff'
import type { NativeChatNoteMark } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { useNativeChatVideoNotes } from './video/use-native-chat-video-notes'

/** The media as laid out by the viewport: the image or the video, with the numbered marks over it.
 *  A video's marks show only on their own frame and hide while a frame is captured. */
export function NativeChatMediaViewerPicture({
  kind,
  src,
  title,
  broken,
  view,
  className,
  video,
  editor,
  annotating,
  onPlace,
  onOpenNote,
  imageLoadedSrc,
  onImageLoaded,
  onImageError,
  fallback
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
  video: ReturnType<typeof useNativeChatVideoNotes>
  editor: NativeChatNotesEditor
  annotating: boolean
  onPlace: (mark: NativeChatNoteMark) => void
  onOpenNote: (id: string) => void
  /** The image source already read, so it isn't loaded again. */
  imageLoadedSrc: string | null
  onImageLoaded: (loaded: NativeChatMediaLoaded & { src: string }) => void
  onImageError: () => void
  fallback?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const isVideo = kind === 'video'
  const laidOut = Boolean(src && view)
  const style: React.CSSProperties = view
    ? {
        width: view.size.width * view.scale,
        height: view.size.height * view.scale,
        transform: `translate(${view.offset.x}px, ${view.offset.y}px)`
      }
    : { width: 1, height: 1, visibility: 'hidden' }
  const { notes, pending } = editor
  const shownPending =
    pending && (!isVideo || video.onShownFrame([pending]).length > 0) ? pending : null
  return (
    <>
      {/* A video's element reads its own size, so it is mounted (unseen) before it is laid out. */}
      {(laidOut || isVideo) && src && !broken ? (
        <div className={cn('absolute top-0 left-0', className)} style={style}>
          {isVideo ? (
            <video
              ref={video.player.videoRef}
              src={src}
              preload="metadata"
              playsInline
              aria-label={title}
              {...video.player.videoProps}
              className="pointer-events-none size-full rounded-md object-contain shadow-floating"
            />
          ) : (
            <img
              src={src}
              alt={title}
              draggable={false}
              className="pointer-events-none size-full select-none rounded-md shadow-floating ring-1 ring-black/10 dark:ring-white/10"
            />
          )}
          <div ref={video.layerRef} className="absolute inset-0">
            {laidOut && !video.capturing ? (
              <NativeChatMediaMarks
                notes={isVideo ? video.onShownFrame(notes) : notes}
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
      {!src || broken || (isVideo && !laidOut) ? (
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
