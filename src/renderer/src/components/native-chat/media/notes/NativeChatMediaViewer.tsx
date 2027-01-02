import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { useNativeChatImageFrame, useNotedImage } from '../images/native-chat-image-original'
import { copyableNativeChatImageSrc } from '../images/native-chat-image-copy'
import { imageDownloadName } from '../images/native-chat-image-download'
import { nativeChatMediaViewerFit } from './native-chat-media-viewer-insets'
import { NativeChatMediaOpenNote } from './NativeChatMediaNoteBubble'
import { NativeChatMediaViewerPicture } from './NativeChatMediaViewerPicture'
import { NativeChatMediaNotesPanel } from './NativeChatMediaNotesPanel'
import { nativeChatNoteTimeDigits } from './native-chat-media-notes'
import { NativeChatMediaViewerDock } from './NativeChatMediaViewerChrome'
import { nativeChatNotesStatusLine } from './NativeChatMediaNotesStatus'
import { NativeChatMediaViewerTopBar } from './NativeChatMediaViewerTopBar'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import type * as Viewer from './native-chat-media-viewer-props'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason, notePlacement } from './native-chat-notes-reasons'
import { useNativeChatNotesStartZoom } from './use-native-chat-notes-start-zoom'
import {
  nativeChatNoteNumber,
  useShowOpenNativeChatNote
} from './native-chat-media-note-bubble-place'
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
  MEDIA_VIEWER_CURSOR_CLASS,
  nativeChatEscapeFinishes
} from './native-chat-media-viewport-keys'

const NOOP = (): void => {}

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
      onCloseAutoFocus={(event) => {
        props.onCloseAutoFocus?.(event)
        if (!event.defaultPrevented) {
          focusHandlers.onCloseAutoFocus(event)
        }
      }}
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
  startAnnotating = false,
  onPrevious,
  onNext,
  position,
  kind = 'image',
  videoTab,
  onOpenInEditor,
  toolbarActions,
  closeThenRef,
  actionsRef,
  picture: { frame, src: currentSrc, imageFailed, stepped: animateSwap, onImageLoaded },
  frozenDockTop,
  onFreezeDockTop
}: Viewer.ViewerBodyProps): React.JSX.Element {
  const editor = useNativeChatNotesEditor({ notes, offset, imageSrc: frame?.src })
  const startWithNotes = Boolean(notes?.length) || (startAnnotating && annotatable)
  const [wantsAnnotating, setAnnotating] = useState(startWithNotes)
  const [panelHidden, setPanelHidden] = useState(true)
  const isVideo = kind === 'video'
  const videoContext = isVideo ? (videoTab ? 'tab' : 'chat') : undefined
  const pinned = useNotedImage(currentSrc, refreshingSrc, editor.imageSrc)
  const originalSrc = currentSrc ?? pinned ?? null
  // A preview can fill an empty viewer, never replace a decoded frame for this key.
  const src = editor.imageSrc ?? originalSrc ?? (frame ? null : (previewSrc ?? null))
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  const video = useNativeChatVideoNotes({
    active: isVideo,
    tabPlayer: videoTab?.player,
    src,
    editor,
    // A capture landing after annotating ended (Escape while it ran) places nothing.
    place: (mark, time) => void (annotating && place(mark, time))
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
  const showNotes = annotating || editor.status?.kind === 'error'
  const emptied = !panelHidden && editor.notes.length === 0
  // Never while a video frame is read: over the picture, the list would be in it.
  const listOpen = !panelHidden && showNotes && !emptied && !video.capturing
  // Focus stays on the viewport for keyboard pan, zoom, stepping, and Escape.
  const focusMedia = useCallback(() => viewportRef.current?.focus({ preventScroll: true }), [])
  /** After its box closes, to the note's number; with none, to the media. */
  const focusNote = useCallback((id?: string): void => {
    const viewport = viewportRef.current
    const number = viewport && id ? nativeChatNoteNumber(viewport, id) : null
    ;(number ?? viewport)?.focus({ preventScroll: true })
  }, [])
  const { close, sendNotes } = useNativeChatNotesDelivery({
    opener,
    videoTab,
    loaded,
    editor,
    title,
    onOpenChange,
    onRestored: () => {
      // The failure is said where the list would cover it.
      setPanelHidden(true)
      setAnnotating(true)
    }
  })
  // Dock actions that close first (File/Link actions) go through the same guarded close.
  useLayoutEffect(() => {
    if (!closeThenRef) {
      return
    }
    closeThenRef.current = (then) => void close(then)
    return () => {
      closeThenRef.current = null
    }
  }, [close, closeThenRef])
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
  useShowOpenNativeChatNote(editor.pending ?? editor.editing, fullPanZoom)
  useNativeChatNotesStartZoom(annotating && !isVideo, loaded, fullPanZoom)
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

  const leaveAnnotationMode = (): void => {
    editor.keepDraft()
    setAnnotating(false)
  }
  const finishAnnotating = isVideo ? leaveAnnotationMode : close
  const place: typeof editor.place = (mark, time) => {
    setPanelHidden(true)
    return editor.place(mark, time)
  }
  // The list and an open note are never both there: opening one closes the other, words kept.
  const openNote = (id: string): void => {
    setAnnotating((wanted) => wanted || canAnnotate)
    setPanelHidden(true)
    editor.open(id)
  }
  // The row that had focus goes with the list, so the picture's keys work at once.
  const hideList = (): void => {
    setPanelHidden(true)
    focusMedia()
  }
  // Undo can take the last note from under an open list: it closes for good, not only for now.
  useEffect(() => {
    if (emptied) {
      setPanelHidden(true)
      focusMedia()
    }
  }, [emptied, focusMedia])
  const showList = (): void => {
    // While a frame is read or notes are being added, the open note can't close: the list waits.
    if (!editor.locked && !video.capturing) {
      editor.keepDraft()
      setPanelHidden(false)
    }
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
          hideList: listOpen ? hideList : null,
          // An empty new note goes, and its number with it.
          focusMedia: () =>
            focusNote(editor.draftText.trim() ? (editor.pending ?? editor.editing)?.id : undefined),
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
          togglePanel: () => (panelHidden ? showList() : hideList()),
          togglePlay: video.togglePlay
        })
    }
  })

  const view = loaded && viewOffset ? { size: loaded.size, scale, offset: viewOffset } : null
  // A video's dock stays at the bottom with its playback bar; an image's follows the picture.
  const pictureBottom =
    viewOffset && loaded && !isVideo ? viewOffset.y + loaded.size.height * scale : null
  const videoNotice = isVideo ? video.notice(annotating, scale) : null
  const startNote = isVideo ? video.placeOnFrame : placing ? place : NOOP
  // The first click on the picture only closes the list over it, before any frame is read.
  const onPlace = listOpen ? hideList : startNote

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        videoContext={videoContext}
        videoTab={videoTab}
        sendNotes={sendNotes}
        retryImage={
          failed
            ? () => {
                // Clear the viewer's own failure latch so the loader mounts and retries.
                setBrokenSrc(null)
                onRetryImage?.()
              }
            : undefined
        }
        editor={editor}
        onClose={() => void close()}
      />
      <div className="absolute inset-0" onWheelCapture={still.onWheelCapture}>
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
            'relative size-full touch-none overflow-hidden select-none outline-none',
            !annotating && cursor && !imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor]
          )}
        >
          <NativeChatMediaViewerPicture
            {...{ kind, src, title, broken }}
            view={view}
            className={cn(
              imageCursor && cursor && MEDIA_VIEWER_CURSOR_CLASS[cursor],
              animateSwap && 'media-stage-crossfade'
            )}
            {...video.picture}
            editor={editor}
            // Over an open list the picture takes the click too, even when no note can be made.
            annotating={placing || listOpen}
            movable={placing && !editor.locked}
            onPlace={onPlace}
            onOpenNote={openNote}
            imageLoadedSrc={imageLoaded?.src ?? null}
            onImageLoaded={onImageLoaded}
            onImageError={() => setBrokenSrc(src)}
            fallback={fallback}
          />
        </div>
        <NativeChatMediaOpenNote
          editor={editor}
          stuck={placementReason !== undefined}
          view={view}
          viewport={panZoom.viewport}
          video={isVideo ? video : null}
          onClosed={focusNote}
        />
        <NativeChatMediaViewerDock
          downloadName={imageDownloadName(title, source)}
          src={hasUsableOriginal ? originalSrc : null}
          panZoom={panZoom}
          inVideoTab={!!videoTab}
          annotating={annotating}
          escFinishes={nativeChatEscapeFinishes(editor, listOpen)}
          canAnnotate={canAnnotate}
          list={
            listOpen ? (
              <NativeChatMediaNotesPanel
                notes={editor.notes}
                timeDigits={nativeChatNoteTimeDigits(editor.notes)}
                onOpenNote={openNote}
              />
            ) : null
          }
          noteCount={editor.notes.length}
          step={step}
          annotateReason={annotateReason}
          annotateHidden={phone || annotateHidden}
          pictureBottom={pictureBottom}
          frozenTop={frozenDockTop}
          onFreezeTop={onFreezeDockTop}
          onAnnotate={() => (annotating ? finishAnnotating() : startAnnotatingNow())}
          onToggleList={listOpen ? () => setPanelHidden(true) : showList}
          onOpenInEditor={onOpenInEditor ? () => void close(onOpenInEditor) : undefined}
          toolbarActions={toolbarActions}
          zoomLockedReason={still.zoomLockedReason}
          transport={isVideo && loaded ? <NativeChatVideoTransport video={video} /> : null}
          notice={isVideo ? videoNotice : placementReason}
          status={nativeChatNotesStatusLine({
            editor,
            inTab: Boolean(videoTab),
            keepRemovalNotice: !hasUsableOriginal,
            capturing: video.capturing,
            hint: placing && !videoNotice
          })}
        />
      </div>
    </>
  )
}
