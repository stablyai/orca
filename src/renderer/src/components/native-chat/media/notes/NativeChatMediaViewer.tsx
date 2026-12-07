import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import type { PanZoomInsets } from '../../../../../../shared/document-preview/pan-zoom-view'
import { NativeChatMediaViewerPicture } from './NativeChatMediaViewerPicture'
import {
  NativeChatMediaNotesHolder,
  NativeChatMediaViewerDock,
  NativeChatMediaViewerTopBar
} from './NativeChatMediaViewerChrome'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { NativeChatMediaNote, NativeChatNotesSource } from './native-chat-media-notes'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
import type { NativeChatMediaLoaded } from './native-chat-notes-handoff'
import {
  useNativeChatVideoAnnotatingStill,
  useNativeChatVideoNotes
} from './video/use-native-chat-video-notes'
import { NativeChatVideoTransport } from './video/NativeChatVideoTransport'
import {
  useNativeChatMediaViewerFocus,
  useNativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'
import { useViewerZoomCommands } from '@/components/editor/viewer-viewport/use-viewer-zoom-commands'
import {
  buildNativeChatMediaViewerStep,
  focusNativeChatMediaViewportSoon,
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaEscape,
  handleNativeChatMediaViewportKey,
  MEDIA_VIEWER_CURSOR_CLASS
} from './native-chat-media-viewport-keys'

const NOOP = (): void => {}
type ImageLoaded = NativeChatMediaLoaded & { src: string }
// Clears the h-11 (44px) top bar and bottom-pinned floating dock (38px bar + margin) for fit and pan.
const MEDIA_VIEWER_PAN_INSETS: PanZoomInsets = { top: 44, right: 0, bottom: 64, left: 0 }
// A video also clears its playback bar, which sits above the dock.
const MEDIA_VIEWER_VIDEO_INSETS: PanZoomInsets = { top: 44, right: 0, bottom: 108, left: 0 }

type ViewerDialogActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}

export type NativeChatMediaViewerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | null
  title: string
  source: NativeChatNotesSource
  opener: React.RefObject<Element | null>
  initialNotes?: readonly NativeChatMediaNote[]
  offset?: number
  fallback?: React.ReactNode
  annotatable?: boolean
  startAnnotating?: boolean
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  copySrc?: string
  onPrevious?: (() => void) | null
  position?: { index: number; count: number }
  onNext?: (() => void) | null
  /** A video: played under its frame, with each note on the frame it was made on. */
  kind?: 'image' | 'video'
  /** A video opened from a link: its editor tab, reached through Close so no note is dropped. */
  onOpenInEditor?: () => void
}

/** Full-window image viewer with notes: Annotate, numbered pins and boxes, and a Notes panel. */
export function NativeChatMediaViewer(props: NativeChatMediaViewerProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <ViewerDialogShell {...props} /> : null}
    </Dialog>
  )
}

function ViewerDialogShell(props: NativeChatMediaViewerProps): React.JSX.Element {
  const focusSession = useNativeChatMediaViewerFocusSession()
  const actionsRef = useRef<ViewerDialogActions | null>(null)
  const mediaKey = props.source.path ?? props.source.url ?? props.title
  const [stepState, setStepState] = useState({ key: mediaKey, stepped: false })
  // Kept on the stationary shell so repeated Next/Previous clicks never shift the dock under the pointer.
  const [frozenDockTop, setFrozenDockTop] = useState<number | null>(null)
  if (stepState.key !== mediaKey) {
    setStepState({ key: mediaKey, stepped: true })
  }
  const focusMedia = useCallback(() => actionsRef.current?.focusMedia(), [])
  const focusHandlers = useNativeChatMediaViewerFocus(focusSession, focusMedia)

  return (
    <DialogContent
      aria-describedby={undefined}
      showCloseButton={false}
      surface="media-canvas"
      data-native-chat-copy-image-src={props.copySrc}
      {...focusHandlers}
      onInteractOutside={(event) => {
        props.onInteractOutside?.(event)
        if (event.defaultPrevented) {
          return
        }
        event.preventDefault()
        void actionsRef.current?.close()
      }}
      onEscapeKeyDown={(event) => actionsRef.current?.onEscapeKeyDown(event)}
      onKeyDown={(event) => actionsRef.current?.onKeyDown(event)}
    >
      <DialogTitle className="sr-only">{props.title}</DialogTitle>
      <ViewerBody
        key={mediaKey}
        {...props}
        actionsRef={actionsRef}
        animateSwap={stepState.stepped}
        frozenDockTop={frozenDockTop}
        onFreezeDockTop={setFrozenDockTop}
      />
    </DialogContent>
  )
}

function ViewerBody({
  onOpenChange,
  src,
  title,
  opener,
  initialNotes,
  offset = 0,
  fallback,
  annotatable = true,
  startAnnotating = false,
  onPrevious,
  onNext,
  position,
  kind = 'image',
  onOpenInEditor,
  actionsRef,
  animateSwap,
  frozenDockTop,
  onFreezeDockTop
}: NativeChatMediaViewerProps & {
  actionsRef: React.RefObject<ViewerDialogActions | null>
  animateSwap: boolean
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}): React.JSX.Element {
  const editor = useNativeChatNotesEditor({ notes: initialNotes ?? [], offset })
  const [wantsAnnotating, setAnnotating] = useState(
    Boolean(initialNotes?.length) || (startAnnotating && annotatable)
  )
  const [panelHidden, setPanelHidden] = useState(false)
  const isVideo = kind === 'video'
  const layout = useNativeChatMediaViewerLayout(isVideo)
  const [imageLoaded, setImageLoaded] = useState<ImageLoaded | null>(null)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  // Set when the close or Clear prompt is answered: it goes on once the answered note is settled.
  const afterPrompt = useRef<'close' | 'clear' | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  const video = useNativeChatVideoNotes({
    active: isVideo,
    src,
    editor,
    place: (mark, time) => place(mark, time),
    showPanel: () => setPanelHidden(false)
  })
  const loaded = isVideo ? video.loaded : imageLoaded
  const broken = src !== null && (isVideo ? video.player.broken : brokenSrc === src)
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  // A video's frames are screen captures, never larger than notes images: its size isn't checked.
  const annotateReason =
    video.annotateReason ??
    nativeChatAnnotateReason(t, annotatable, isVideo ? undefined : loaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  // Where the notes panel shows now: beside the picture (wide or compact), as a sheet, or not at all.
  const panelShown = annotating && !panelHidden ? layout : null
  const { notes } = editor
  // The unzoomed viewport takes focus, so its ring always shows whole, at any zoom.
  const focusMedia = useCallback(
    (): void => viewportRef.current?.focus({ preventScroll: true }),
    []
  )
  const resumeAnnotating = useCallback(() => setAnnotating(true), [])
  const showPanel = useCallback(() => setPanelHidden(false), [])
  const { close, resumeClose } = useNativeChatNotesDelivery({
    opener,
    loaded,
    editor,
    title,
    onOpenChange,
    showPanel,
    onRestored: resumeAnnotating
  })
  // A click outside closes through the same guard as Close, never dropping notes without a word.
  const handleScrimClick = useCallback((): void => {
    if (menuOpenAtPointerDownRef.current) {
      menuOpenAtPointerDownRef.current = false
      return
    }
    void close()
  }, [close])
  const fullPanZoom = usePanZoomViewport({
    content: loaded?.size ?? null,
    contain: true,
    fitPadding: 20,
    insets: isVideo ? MEDIA_VIEWER_VIDEO_INSETS : MEDIA_VIEWER_PAN_INSETS,
    actualSizeClickZoom: 2,
    zoomedDragPans: !annotating,
    metaWheelZooms: true,
    onClickOutsideContent: !loaded ? undefined : annotating ? NOOP : handleScrimClick
  })
  // While a video is annotated it holds still and fitted.
  const still = useNativeChatVideoAnnotatingStill(isVideo && annotating, fullPanZoom, video.player)
  const { panZoom } = still
  // ⌘+ ⌘− ⌘0 zoom here as in Orca's other image viewers.
  useViewerZoomCommands(panZoom, 'popup')
  const { setCanvas, canvasHandlers, cursor, scale, offset: viewOffset } = panZoom
  const imageCursor = !annotating && (cursor === 'zoom-in' || cursor === 'zoom-out')
  // Stepping away would drop notes in progress, so it waits until there are none.
  const step = buildNativeChatMediaViewerStep({
    position,
    onPrevious,
    onNext,
    canStep: notes.length === 0 && !editor.pending,
    blockedReason: t(
      'components.native-chat.notes.stepBlocked',
      'Close or clear notes to move between images'
    )
  })

  useLayoutEffect(() => {
    if (animateSwap) {
      focusMedia()
    }
  }, [animateSwap, focusMedia])

  useEffect(() => {
    const action = afterPrompt.current
    // While Close holds the notes, an answered Clear waits for them to be released.
    if (action && !editor.hasUnadded && !editor.confirm && !editor.locked) {
      afterPrompt.current = null
      if (action === 'close') {
        void resumeClose()
      } else {
        editor.clear()
        viewportRef.current?.focus({ preventScroll: true })
      }
    }
  }, [resumeClose, editor])

  const finishAnnotating = useCallback((): void => {
    if (editor.hasUnadded) {
      setPanelHidden(false)
      editor.setConfirm({ reason: 'done' })
      return
    }
    editor.closeEditor()
    setAnnotating(false)
  }, [editor])
  const place: typeof editor.place = (mark, time) => {
    setPanelHidden(false)
    return editor.place(mark, time)
  }

  const startAnnotatingNow = (): void => {
    setAnnotating(true)
    focusNativeChatMediaViewportSoon(viewportRef.current)
  }

  useLayoutEffect(() => {
    actionsRef.current = {
      focusMedia,
      close,
      onEscapeKeyDown: (event) =>
        handleNativeChatMediaEscape(event, {
          editor,
          annotating,
          showPanel,
          focusMedia,
          finishAnnotating,
          close: () => void close()
        }),
      onKeyDown: (event) =>
        handleNativeChatMediaDialogKey(event, {
          editor,
          annotating,
          canAnnotate,
          step,
          startAnnotating: startAnnotatingNow,
          finishAnnotating,
          togglePanel: () => setPanelHidden((hidden) => !hidden),
          togglePlay: video.togglePlay
        })
    }
  })

  // A video's dock stays at the bottom with its playback bar; an image's follows the picture.
  const pictureBottom =
    src && viewOffset && loaded && !isVideo ? viewOffset.y + loaded.size.height * scale : null
  const onPlace = isVideo ? video.placeOnFrame : place

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        noteCount={notes.length}
        onClose={() => void close()}
      />
      <div
        className={cn(
          'absolute inset-0',
          panelShown === 'wide' && 'right-[21.5rem]',
          panelShown === 'compact' && 'right-[260px]',
          panelShown === 'sheet' && 'bottom-[54%]'
        )}
        onWheelCapture={still.onWheelCapture}
      >
        <div
          ref={(element) => {
            viewportRef.current = element
            setCanvas(element)
          }}
          onPointerDownCapture={() => {
            onFreezeDockTop(null)
            menuOpenAtPointerDownRef.current = Boolean(
              document.querySelector('[data-native-chat-context-menu][data-state="open"]')
            )
          }}
          {...canvasHandlers}
          tabIndex={0}
          role={annotating ? 'application' : undefined}
          aria-label={
            annotating
              ? t(
                  'components.native-chat.notes.mediaLabel',
                  'Media. Click to pin a spot or drag to box an area; Enter pins the center.'
                )
              : title
          }
          onKeyDown={(event) => {
            if (handleNativeChatMediaViewportKey(event, { panZoom, annotating, onPlace })) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          className={cn(
            'relative size-full touch-none overflow-hidden',
            // A frame is captured as shown: no focus ring in it while that happens.
            !video.capturing &&
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-media-note-ring',
            !annotating && cursor && !imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor]
          )}
        >
          <NativeChatMediaViewerPicture
            kind={kind}
            src={src}
            title={title}
            broken={broken}
            view={loaded && viewOffset ? { size: loaded.size, scale, offset: viewOffset } : null}
            className={cn(
              imageCursor && cursor && MEDIA_VIEWER_CURSOR_CLASS[cursor],
              animateSwap && 'media-stage-crossfade'
            )}
            {...video.picture}
            editor={editor}
            annotating={annotating}
            onPlace={onPlace}
            onOpenNote={(id) => {
              if (canAnnotate) {
                setAnnotating(true)
              }
              setPanelHidden(false)
              editor.open(id)
            }}
            imageLoadedSrc={imageLoaded?.src ?? null}
            onImageLoaded={(next) => setImageLoaded(next)}
            onImageError={() => setBrokenSrc(src)}
            fallback={fallback}
          />
        </div>
        <NativeChatMediaViewerDock
          title={title}
          src={src}
          panZoom={panZoom}
          annotating={annotating}
          canAnnotate={canAnnotate}
          panelHidden={annotating && panelHidden}
          noteCount={notes.length}
          step={step}
          annotateReason={annotateReason}
          annotateHidden={phone}
          aboveSheet={panelShown === 'sheet'}
          pictureBottom={pictureBottom}
          frozenTop={frozenDockTop}
          onFreezeTop={onFreezeDockTop}
          onAnnotate={() => (annotating ? finishAnnotating() : startAnnotatingNow())}
          onShowNotes={() => setPanelHidden(false)}
          onOpenInEditor={onOpenInEditor ? () => void close(onOpenInEditor) : undefined}
          zoomLockedReason={still.zoomLockedReason}
          transport={isVideo && loaded ? <NativeChatVideoTransport video={video} /> : null}
          notice={video.notice(annotating, scale)}
        />
      </div>
      {annotating && !panelHidden ? (
        <NativeChatMediaNotesHolder
          editor={editor}
          layout={layout}
          onHide={() => setPanelHidden(true)}
          onConfirmed={(reason) => {
            if (reason === 'close' || reason === 'clear') {
              afterPrompt.current = reason
            } else if (reason === 'done') {
              setAnnotating(false)
            } else {
              focusMedia()
            }
          }}
          onEditorClosed={focusMedia}
        />
      ) : null}
    </>
  )
}
