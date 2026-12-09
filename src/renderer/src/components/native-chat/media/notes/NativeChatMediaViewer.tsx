import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import type {
  PanZoomInsets,
  PanZoomSize
} from '../../../../../../shared/document-preview/pan-zoom-view'
import { NativeChatMediaMarks } from './NativeChatMediaMarks'
import {
  NativeChatMediaImageLoader,
  NativeChatMediaNotesHolder,
  NativeChatMediaViewerDock,
  NativeChatMediaViewerTopBar
} from './NativeChatMediaViewerChrome'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { NativeChatMediaNote, NativeChatNotesSource } from './native-chat-media-notes'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerNarrow } from './use-native-chat-media-viewer-narrow'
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
// Clears the h-11 (44px) top bar and bottom-pinned floating dock (38px bar + margin) for fit and pan.
const MEDIA_VIEWER_PAN_INSETS: PanZoomInsets = { top: 44, right: 0, bottom: 64, left: 0 }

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
  const closeShortcutRef = useImagePreviewCloseShortcut(() => void actionsRef.current?.close())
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
      ref={closeShortcutRef}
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
  const narrow = useNativeChatMediaViewerNarrow()
  const [loaded, setLoaded] = useState<{
    src: string
    size: PanZoomSize
    image: HTMLImageElement
  } | null>(null)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
  const broken = src !== null && brokenSrc === src
  // Set when the close or Clear prompt is answered: it goes on once the answered note is settled.
  const afterPrompt = useRef<'close' | 'clear' | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const menuOpenAtPointerDownRef = useRef(false)
  const t = useTranslate()
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  const annotateReason = nativeChatAnnotateReason(t, annotatable, loaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  const showWidePanel = annotating && !panelHidden && !narrow
  const showNarrowSheet = annotating && !panelHidden && narrow
  const { notes } = editor
  // Focus stays on the viewport for keyboard pan, zoom, stepping, and Escape.
  const focusMedia = useCallback(
    (): void => viewportRef.current?.focus({ preventScroll: true }),
    []
  )
  const resumeAnnotating = useCallback(() => setAnnotating(true), [])
  const showPanel = useCallback(() => setPanelHidden(false), [])
  const { close } = useNativeChatNotesDelivery({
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
  const panZoom = usePanZoomViewport({
    content: loaded?.size ?? null,
    contain: true,
    fitPadding: 20,
    insets: MEDIA_VIEWER_PAN_INSETS,
    actualSizeClickZoom: 2,
    zoomedDragPans: !annotating,
    metaWheelZooms: true,
    onClickOutsideContent: !loaded ? undefined : annotating ? NOOP : handleScrimClick
  })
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
        void close()
      } else {
        editor.clear()
        viewportRef.current?.focus({ preventScroll: true })
      }
    }
  }, [close, editor])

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
          togglePanel: () => setPanelHidden((hidden) => !hidden)
        })
    }
  })

  const pictureBottom =
    src && viewOffset && loaded ? viewOffset.y + loaded.size.height * scale : null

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
          showWidePanel && 'right-[21.5rem]',
          showNarrowSheet && 'bottom-[54%]'
        )}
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
            if (handleNativeChatMediaViewportKey(event, { panZoom, annotating, onPlace: place })) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          className={cn(
            'relative size-full touch-none overflow-hidden outline-none',
            !annotating && cursor && !imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor]
          )}
        >
          {src && viewOffset && loaded ? (
            <div
              className={cn(
                'absolute top-0 left-0',
                imageCursor && MEDIA_VIEWER_CURSOR_CLASS[cursor],
                animateSwap && 'media-stage-crossfade'
              )}
              style={{
                width: loaded.size.width * scale,
                height: loaded.size.height * scale,
                transform: `translate(${viewOffset.x}px, ${viewOffset.y}px)`
              }}
            >
              <img
                src={src}
                alt={title}
                draggable={false}
                className="pointer-events-none size-full select-none rounded-md shadow-floating ring-1 ring-black/10 dark:ring-white/10"
              />
              <div className="absolute inset-0">
                <NativeChatMediaMarks
                  notes={notes}
                  pending={editor.pending}
                  selectedId={editor.editing?.id ?? editor.pending?.id ?? null}
                  annotating={annotating}
                  onPlace={(mark) => place(mark)}
                  onOpen={(id) => {
                    if (canAnnotate) {
                      setAnnotating(true)
                    }
                    setPanelHidden(false)
                    editor.open(id)
                  }}
                  onMove={editor.move}
                />
              </div>
            </div>
          ) : null}
          {src && loaded?.src !== src && !broken ? (
            <NativeChatMediaImageLoader
              key={src}
              src={src}
              onLoaded={(next) => setLoaded({ src, ...next })}
              onError={() => setBrokenSrc(src)}
            />
          ) : null}
          {!src || broken ? (
            <div className="flex size-full items-center justify-center">{fallback}</div>
          ) : null}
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
          aboveSheet={showNarrowSheet}
          pictureBottom={pictureBottom}
          frozenTop={frozenDockTop}
          onFreezeTop={onFreezeDockTop}
          onAnnotate={() => (annotating ? finishAnnotating() : startAnnotatingNow())}
          onShowNotes={() => setPanelHidden(false)}
        />
      </div>
      {annotating && !panelHidden ? (
        <NativeChatMediaNotesHolder
          editor={editor}
          narrow={narrow}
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
