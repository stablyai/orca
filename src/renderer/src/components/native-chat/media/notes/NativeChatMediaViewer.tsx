import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  usePanZoomViewport,
  type PanZoomCursor
} from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import type { PanZoomSize } from '../../../../../../shared/document-preview/pan-zoom-view'
import { NativeChatMediaMarks } from './NativeChatMediaMarks'
import { NativeChatMediaNotesPanel } from './NativeChatMediaNotesPanel'
import {
  NativeChatMediaImageLoader,
  NativeChatMediaViewerDock,
  NativeChatMediaViewerTopBar
} from './NativeChatMediaViewerChrome'
import { useNativeChatNotesEditor } from './use-native-chat-notes-editor'
import {
  nativeChatNoteTimesNeedTenths,
  type NativeChatMediaNote,
  type NativeChatNotesSource
} from './native-chat-media-notes'
import { useNativeChatNotesDelivery } from './use-native-chat-notes-delivery'
import { nativeChatAnnotateReason } from './native-chat-notes-reasons'
import { useNativeChatMediaViewerNarrow } from './use-native-chat-media-viewer-narrow'
import {
  useNativeChatMediaViewerFocus,
  useNativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'
import { useViewerZoomCommands } from '@/components/editor/viewer-viewport/use-viewer-zoom-commands'
import {
  focusNativeChatMediaViewportSoon,
  handleNativeChatMediaDialogKey,
  handleNativeChatMediaEscape,
  handleNativeChatMediaViewportKey
} from './native-chat-media-viewport-keys'

const CURSOR_CLASS: Record<PanZoomCursor, string> = {
  'zoom-in': 'cursor-zoom-in',
  'zoom-out': 'cursor-zoom-out',
  grab: 'cursor-grab',
  grabbing: 'cursor-grabbing'
}

// Absorbs clicks outside the image while annotating so a near-edge miss never zooms or closes.
const NOOP = (): void => {}

type ViewerDialogActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}

export type NativeChatMediaViewerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Displayable, same-origin source (a blob or data URL), so the marked image can be drawn. */
  src: string | null
  title: string
  source: NativeChatNotesSource
  /** An element inside the chat, used to find its message box. */
  opener: React.RefObject<Element | null>
  /** Notes the viewer opens with, ready to place more. */
  initialNotes?: readonly NativeChatMediaNote[]
  /** Numbering goes on after this: notes already drawn into an image being annotated again. */
  offset?: number
  fallback?: React.ReactNode
  /** False for web images: drawing them would need a cross-origin read, so they are view-only. */
  annotatable?: boolean
  /** Opens ready to place notes (Annotate pressed in the chat's image set). */
  startAnnotating?: boolean
  /** Keeps the viewer open while the chat's own image menu is used over it. */
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  /** The image the chat's context menu copies. */
  copySrc?: string
  /** In a message's set of images: back and on, by the arrows or ← and →; null at that end. */
  onPrevious?: (() => void) | null
  /** Which of the message's images this is. */
  position?: { index: number; count: number }
  onNext?: (() => void) | null
}

/** Full-window image viewer with notes: Annotate, numbered pins and boxes, and a Notes panel;
 *  Close puts the notes in the message box. */
export function NativeChatMediaViewer(props: NativeChatMediaViewerProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <ViewerDialogShell {...props} /> : null}
    </Dialog>
  )
}

/** Keeps the translucent scrim and dialog mounted while stepping between images (no remount flash). */
function ViewerDialogShell(props: NativeChatMediaViewerProps): React.JSX.Element {
  const focusSession = useNativeChatMediaViewerFocusSession()
  const actionsRef = useRef<ViewerDialogActions | null>(null)
  const mediaKey = props.source.path ?? props.source.url ?? props.title
  const [stepState, setStepState] = useState({ key: mediaKey, stepped: false })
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
      className="group/media-viewer"
      data-native-chat-copy-image-src={props.copySrc}
      {...focusHandlers}
      onInteractOutside={(event) => {
        props.onInteractOutside?.(event)
        if (event.defaultPrevented) {
          return
        }
        // A click outside closes through the same guard as Close: an unadded note asks first, and
        // notes go to the message box or say why they can't, never dropped without a word.
        event.preventDefault()
        void actionsRef.current?.close()
      }}
      onEscapeKeyDown={(event) => actionsRef.current?.onEscapeKeyDown(event)}
      onKeyDown={(event) => actionsRef.current?.onKeyDown(event)}
    >
      <DialogTitle className="sr-only">{props.title}</DialogTitle>
      {/* Each image starts fresh for zoom, size, and notes while the dialog frame stays stationary. */}
      <ViewerBody
        key={mediaKey}
        {...props}
        actionsRef={actionsRef}
        animateSwap={stepState.stepped}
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
  animateSwap
}: NativeChatMediaViewerProps & {
  actionsRef: React.RefObject<ViewerDialogActions | null>
  animateSwap: boolean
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
  const t = useTranslate()
  // Phones view sent notes; making notes needs a pointer and a keyboard, so they get no Annotate.
  const phone = window.matchMedia('(pointer: coarse)').matches
  const annotateReason = nativeChatAnnotateReason(t, annotatable, loaded?.size)
  const canAnnotate = annotateReason === null && Boolean(loaded) && !phone
  // An image too large to draw on, found once it loads, stays view-only even when opened to annotate.
  const annotating = wantsAnnotating && annotateReason === null
  const { notes } = editor
  // The unzoomed viewport takes focus, so its ring always shows whole, at any zoom.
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
  const panZoom = usePanZoomViewport({
    content: loaded?.size ?? null,
    contain: true,
    fitPadding: narrow ? 56 : 76,
    actualSizeClickZoom: 2,
    zoomedDragPans: !annotating,
    metaWheelZooms: true,
    onClickOutsideContent: annotating ? NOOP : () => void close()
  })
  // ⌘+ ⌘− ⌘0 zoom here as in Orca's other image viewers.
  useViewerZoomCommands(panZoom, 'popup')
  const { setCanvas, canvasHandlers, cursor, scale, offset: viewOffset } = panZoom
  const imageCursor = !annotating && (cursor === 'zoom-in' || cursor === 'zoom-out')
  // Stepping away would drop notes in progress, so it waits until there are none.
  const stepping = notes.length === 0 && !editor.pending
  const step =
    position && position.count > 1 && (onPrevious !== undefined || onNext !== undefined)
      ? {
          previous: stepping ? (onPrevious ?? null) : null,
          next: stepping ? (onNext ?? null) : null,
          ...position,
          blockedReason: stepping
            ? null
            : t(
                'components.native-chat.notes.stepBlocked',
                'Close or clear notes to move between images'
              )
        }
      : null

  // Restore focus inside the stationary dialog after stepping unmounts the prior image body.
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
          startAnnotating: () => {
            setAnnotating(true)
            focusNativeChatMediaViewportSoon(viewportRef.current)
          },
          finishAnnotating,
          togglePanel: () => setPanelHidden((hidden) => !hidden)
        })
    }
  })

  const showWidePanel = annotating && !panelHidden && !narrow
  const showNarrowSheet = annotating && !panelHidden && narrow

  return (
    <>
      <NativeChatMediaViewerTopBar
        title={title}
        noteCount={notes.length}
        annotating={annotating}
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
            'relative size-full touch-none overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-media-note-ring',
            !annotating && cursor && !imageCursor && CURSOR_CLASS[cursor]
          )}
        >
          {src && viewOffset && loaded ? (
            <div
              className={cn(
                'absolute top-0 left-0',
                imageCursor && CURSOR_CLASS[cursor],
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
        offsetForPanel={showWidePanel}
        onAnnotate={() =>
          annotating
            ? finishAnnotating()
            : (setAnnotating(true), focusNativeChatMediaViewportSoon(viewportRef.current))
        }
        onShowNotes={() => setPanelHidden(false)}
      />
      {annotating && !panelHidden ? (
        <div
          className={cn(
            'absolute z-10',
            narrow
              ? 'inset-x-0 bottom-0 flex max-h-[54%] flex-col'
              : 'top-12 right-3 flex max-h-[calc(100%-6rem)]'
          )}
        >
          <NativeChatMediaNotesPanel
            editor={editor}
            preciseTimes={nativeChatNoteTimesNeedTenths(notes)}
            narrow={narrow}
            onHide={() => setPanelHidden(true)}
            onConfirmed={(reason) => {
              if (reason === 'close' || reason === 'clear') {
                // Goes on at the next render, once the answered note is added or gone.
                afterPrompt.current = reason
              } else if (reason === 'done') {
                setAnnotating(false)
              } else {
                focusMedia()
              }
            }}
            onEditorClosed={focusMedia}
          />
        </div>
      ) : null}
    </>
  )
}
