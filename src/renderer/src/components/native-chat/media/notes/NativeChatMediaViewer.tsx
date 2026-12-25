import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { useNativeChatImageFrame, useNotedImage } from '../images/native-chat-image-original'
import { copyableNativeChatImageSrc } from '../images/native-chat-image-copy'
import { imageDownloadName } from '../images/native-chat-image-download'
import { nativeChatMediaViewerFit } from './native-chat-media-viewer-insets'
import { NativeChatMediaViewerPicture } from './NativeChatMediaViewerPicture'
import {
  MEDIA_VIEWER_STAGE_CLASS,
  NativeChatMediaNotesHolder,
  NativeChatMediaViewerDock
} from './NativeChatMediaViewerChrome'
import { NativeChatMediaViewerTopBar } from './NativeChatMediaViewerTopBar'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import type * as Viewer from './native-chat-media-viewer-props'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason, notePlacement } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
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
import { useImagePreviewCloseShortcut } from '@/components/editor/viewer-viewport/use-image-preview-close-shortcut'
import {
  buildNativeChatMediaViewerStep,
  focusNativeChatMediaViewportSoon,
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaEscape,
  handleNativeChatMediaViewportKey,
  MEDIA_VIEWER_CURSOR_CLASS
} from './native-chat-media-viewport-keys'

const NOOP = (): void => {}

export type { NativeChatMediaViewerProps } from './native-chat-media-viewer-props'

/** Full-window image viewer with notes: Annotate, numbered pins and boxes, and a Notes panel. */
export function NativeChatMediaViewer(props: Viewer.NativeChatMediaViewerProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <ViewerDialogShell {...props} /> : null}
    </Dialog>
  )
}

function ViewerDialogShell(props: Viewer.NativeChatMediaViewerProps): React.JSX.Element {
  const focusSession = useNativeChatMediaViewerFocusSession()
  const actionsRef = useRef<Viewer.ViewerActions | null>(null)
  const closeShortcutRef = useImagePreviewCloseShortcut(() => void actionsRef.current?.close())
  const mediaKey = props.imageKey ?? props.source.path ?? props.source.url ?? props.title
  const picture = useNativeChatImageFrame(mediaKey, props)
  // Kept on the stationary shell so repeated Next/Previous clicks never shift the dock under the pointer.
  const [frozenDockTop, setFrozenDockTop] = useState<number | null>(null)
  const focusMedia = useCallback(() => actionsRef.current?.focusMedia(), [])
  const focusHandlers = useNativeChatMediaViewerFocus(focusSession, focusMedia)

  return (
    <DialogContent
      ref={closeShortcutRef}
      aria-describedby={undefined}
      showCloseButton={false}
      surface="media-canvas"
      data-native-chat-copy-image-src={picture.copySrc}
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
        picture={picture}
        frozenDockTop={frozenDockTop}
        onFreezeDockTop={setFrozenDockTop}
      />
    </DialogContent>
  )
}

function ViewerBody({
  onOpenChange,
  refreshingSrc,
  validatedPreviewSrc: previewSrc,
  onRetryImage,
  onImageRejected,
  title,
  source,
  opener,
  initialNotes: notes,
  offset = 0,
  fallback,
  annotatable = true,
  annotateHidden = false,
  downloadHidden = false,
  startAnnotating = false,
  onPrevious,
  onNext,
  position,
  kind = 'image',
  videoTab,
  onOpenInEditor,
  actionsRef,
  picture: { frame, src: currentSrc, imageFailed, stepped: animateSwap, onImageLoaded },
  frozenDockTop,
  onFreezeDockTop
}: Viewer.ViewerBodyProps): React.JSX.Element {
  const editor = useNativeChatNotesEditor({ notes, offset, imageSrc: frame?.src })
  const startWithNotes = Boolean(notes?.length) || (startAnnotating && annotatable)
  const [wantsAnnotating, setAnnotating] = useState(startWithNotes)
  const [panelHidden, setPanelHidden] = useState(false)
  const [dockWidth, setDockWidth] = useState(0)
  const isVideo = kind === 'video'
  const videoContext = isVideo ? (videoTab ? 'tab' : 'chat') : undefined
  const pinned = useNotedImage(currentSrc, refreshingSrc, editor.imageSrc)
  const originalSrc = currentSrc ?? pinned ?? null
  // A preview can fill an empty viewer, never replace a decoded frame for this key.
  const src = editor.imageSrc ?? originalSrc ?? (frame ? null : (previewSrc ?? null))
  const layout = useNativeChatMediaViewerLayout(isVideo)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  // Set when the close or Clear prompt is answered: it goes on once the answered note is settled.
  const afterPrompt = useRef<'close' | 'clear' | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  const showPanel = useCallback(() => setPanelHidden(false), [])
  const video = useNativeChatVideoNotes({
    active: isVideo,
    tabPlayer: videoTab?.player,
    src,
    editor,
    // A capture landing after annotating ended (Escape while it ran) places nothing.
    place: (mark, time) => void (annotating && place(mark, time)),
    showPanel
  })
  const broken = src !== null && (isVideo ? video.player.broken : brokenSrc === src)
  const failed = !isVideo && (imageFailed || broken)
  const hasNotes = Boolean(editor.pending || editor.notes.length)
  const canReviewNotes = hasNotes || editor.canUndo
  const keepImage = canReviewNotes || editor.canRedo
  const showFrame = editor.imageSrc
    ? frame?.src === editor.imageSrc
    : !failed || keepImage || frame?.src === previewSrc
  const imageLoaded = showFrame ? frame : null
  const hasUsableOriginal = isVideo || imageLoaded?.src === originalSrc
  // History supplies the notice until recovery, even after Retry or Redo.
  if (!hasUsableOriginal && editor.status?.kind === 'removed') {
    editor.setStatus(null)
  }
  const hasDecoded = useRef(false)
  useLayoutEffect(() => {
    hasDecoded.current = Boolean(frame) || hasDecoded.current
    if (frame && !imageLoaded) {
      onImageLoaded(null)
    } else if (failed && !keepImage && !hasDecoded.current) {
      onImageRejected?.()
    }
  }, [failed, frame, imageLoaded, keepImage, onImageLoaded, onImageRejected])
  const loaded = isVideo ? video.loaded : imageLoaded
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  // A video's frames are screen captures, never larger than notes images: its size isn't checked.
  const allowNotes =
    annotatable &&
    (hasUsableOriginal || canReviewNotes || (wantsAnnotating && Boolean(imageLoaded) && !failed))
  const annotateReason =
    video.annotateReason ?? nativeChatAnnotateReason(t, allowNotes, imageLoaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone && !annotateHidden
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  const placing = annotating && hasUsableOriginal
  const placementReason =
    (canReviewNotes || annotating) && !hasUsableOriginal
      ? notePlacement.locked(t, hasNotes ? originalSrc : null, failed, editor.notes.length === 0)
      : undefined
  // Where the notes panel shows now: beside the picture (wide or compact), as a sheet, or not at all.
  const showNotes = annotating || editor.confirm || editor.status?.kind === 'error'
  const panelShown = !panelHidden && showNotes ? layout : null
  const notice = panelShown ? undefined : placementReason
  // Focus stays on the viewport for keyboard pan, zoom, stepping, and Escape.
  const focusMedia = useCallback(() => viewportRef.current?.focus({ preventScroll: true }), [])
  const { close, resumeClose, saveAndReturn, sendNotes } = useNativeChatNotesDelivery({
    opener,
    videoTab,
    loaded,
    editor,
    title,
    onOpenChange,
    showPanel,
    onRestored: () => setAnnotating(true)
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
    ...nativeChatMediaViewerFit(isVideo),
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
    canStep: !hasNotes,
    blockedReason: notePlacement.stepBlocked(t)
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

  const leaveAnnotationMode = (): void => {
    if (editor.hasUnadded) {
      setPanelHidden(false)
      editor.setConfirm({ reason: 'done' })
      return
    }
    editor.closeEditor()
    setAnnotating(false)
  }
  const finishAnnotating =
    !isVideo && (editor.notes.length || editor.hasUnadded) ? close : leaveAnnotationMode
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
          finishAnnotating: leaveAnnotationMode,
          togglePanel: () => setPanelHidden((hidden) => !hidden),
          togglePlay: video.togglePlay
        })
    }
  })

  // A video's dock stays at the bottom with its playback bar; an image's follows the picture.
  const pictureBottom =
    viewOffset && loaded && !isVideo ? viewOffset.y + loaded.size.height * scale : null
  const onPlace = isVideo ? video.placeOnFrame : placing ? place : NOOP

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        videoContext={videoContext}
        videoTab={videoTab}
        sendNotes={sendNotes}
        retryImage={failed ? onRetryImage : undefined}
        editor={editor}
        onClose={videoContext ? saveAndReturn : () => void close()}
      />
      <div
        className={cn('absolute inset-0', panelShown && MEDIA_VIEWER_STAGE_CLASS[panelShown])}
        onWheelCapture={still.onWheelCapture}
      >
        <div
          ref={(element) => {
            viewportRef.current = element
            setCanvas(element)
          }}
          // A frame capture waits for the picture to lie inside this before reading it.
          data-native-chat-media-viewport=""
          data-native-chat-copy-image-src={copyableNativeChatImageSrc(pinned)}
          onPointerDownCapture={() => {
            onFreezeDockTop(null)
            menuOpenAtPointerDownRef.current = Boolean(
              document.querySelector('[data-native-chat-context-menu][data-state="open"]')
            )
          }}
          {...canvasHandlers}
          tabIndex={0}
          role={placing ? 'application' : undefined}
          aria-label={placing ? notePlacement.label(t) : (placementReason ?? title)}
          onKeyDown={(event) => {
            if (
              handleNativeChatMediaViewportKey(event, { panZoom, annotating: placing, onPlace })
            ) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          className={cn(
            'relative size-full touch-none overflow-hidden outline-none',
            !annotating && cursor && !imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor]
          )}
        >
          <NativeChatMediaViewerPicture
            {...{ kind, src, title, broken }}
            view={loaded && viewOffset ? { size: loaded.size, scale, offset: viewOffset } : null}
            className={cn(
              imageCursor && cursor && MEDIA_VIEWER_CURSOR_CLASS[cursor],
              animateSwap && 'media-stage-crossfade'
            )}
            {...video.picture}
            editor={editor}
            annotating={placing}
            onPlace={onPlace}
            onOpenNote={(id) => {
              setAnnotating((wanted) => wanted || canAnnotate)
              setPanelHidden(false)
              editor.open(id)
            }}
            imageLoadedSrc={imageLoaded?.src ?? null}
            onImageLoaded={onImageLoaded}
            onImageError={() => setBrokenSrc(src)}
            fallback={fallback}
          />
        </div>
        <NativeChatMediaViewerDock
          downloadName={downloadHidden ? null : imageDownloadName(title, source)}
          src={hasUsableOriginal ? originalSrc : null}
          panZoom={panZoom}
          inVideoTab={!!videoTab}
          annotating={annotating}
          canAnnotate={canAnnotate}
          panelHidden={annotating && panelHidden}
          noteCount={editor.notes.length}
          step={step}
          annotateReason={annotateReason}
          annotateHidden={phone || annotateHidden}
          aboveSheet={panelShown === 'sheet'}
          pictureBottom={pictureBottom}
          frozenTop={frozenDockTop}
          onFreezeTop={onFreezeDockTop}
          onAnnotate={() => (annotating ? finishAnnotating() : startAnnotatingNow())}
          onShowNotes={() => setPanelHidden(false)}
          onOpenInEditor={onOpenInEditor ? () => void close(onOpenInEditor) : undefined}
          zoomLockedReason={still.zoomLockedReason}
          transport={isVideo && loaded ? <NativeChatVideoTransport video={video} /> : null}
          notice={isVideo ? video.notice(annotating, scale) : notice}
          onControlsWidthChange={panelShown === 'wide' ? setDockWidth : undefined}
        />
      </div>
      {panelShown ? (
        <NativeChatMediaNotesHolder
          editor={editor}
          videoContext={videoContext}
          layout={panelShown}
          stage={{ panZoom, contentSize: loaded?.size ?? null, dockWidth, hasTransport: isVideo }}
          keepRemovalNotice={!hasUsableOriginal}
          placementReason={placementReason}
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
