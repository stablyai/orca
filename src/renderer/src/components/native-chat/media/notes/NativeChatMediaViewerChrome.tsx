import { useRef } from 'react'
import { Check, ChevronLeft, ChevronRight, MessageSquare, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { NativeChatMediaViewerFileActions } from './NativeChatMediaViewerFileActions'
import { MEDIA_VIEWER_PAN_INSETS } from './native-chat-media-viewer-insets'
import type { NativeChatMediaViewerStep } from './native-chat-media-viewport-keys'

/** Floating dock anchored below the image (clamped to the stage bottom): step, zoom, Annotate/Done, Notes, Copy, and Download. */
export function NativeChatMediaViewerDock({
  downloadName,
  src,
  panZoom,
  inVideoTab = false,
  annotating,
  escFinishes,
  canAnnotate,
  list,
  noteCount,
  step,
  annotateReason,
  annotateHidden,
  pictureBottom = null,
  frozenTop = null,
  onFreezeTop,
  onAnnotate,
  onToggleList,
  onOpenInEditor,
  toolbarActions = null,
  zoomLockedReason = null,
  transport = null,
  notice,
  status = null
}: {
  downloadName: string
  src: string | null
  inVideoTab?: boolean
  panZoom: PanZoomViewport
  annotating: boolean
  /** Esc finishes now, rather than closing an open note or the list first. */
  escFinishes: boolean
  canAnnotate: boolean
  /** The open notes list, or null while it is closed. */
  list: React.ReactNode
  noteCount: number
  step: NativeChatMediaViewerStep | null
  annotateReason: string | null
  annotateHidden: boolean
  /** Stage-relative Y coordinate of the rendered picture bottom, so short images keep the dock nearby. */
  pictureBottom?: number | null
  /** Locked top coordinate while the pointer is using the dock, so stepping or zooming never shifts buttons under it. */
  frozenTop?: number | null
  onFreezeTop?: (top: number | null) => void
  onAnnotate: () => void
  onToggleList: () => void
  /** A video opened from a link: its editor tab, in place of Copy and Download. */
  onOpenInEditor?: () => void
  /** Extra controls after Copy and Download, e.g. a Markdown image's File/Link actions. */
  toolbarActions?: React.ReactNode
  /** Why zoom is off right now (a video being annotated); null when it isn't. */
  zoomLockedReason?: string | null
  /** A video's playback bar, shown above the dock. */
  transport?: React.ReactNode
  /** A line said above the controls, seen without hovering: why notes can't be made here, or how
   *  the frames will be sent. Null: a video's line, empty now. Undefined: no line (an image). */
  notice?: string | null
  /** The notes' own line (Undo, a failure): under an image's controls, in a video's notice row.
   *  Left out while a frame is captured. */
  status?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const dockGroupRef = useRef<HTMLDivElement>(null)
  const zoomPercent = Math.round(panZoom.scale * 100)
  const canToggleZoom = panZoom.scale > 0 && (!panZoom.isFitted || panZoom.canZoomIn)
  const toggleZoom = (): void => {
    if (!panZoom.isFitted) {
      panZoom.fit()
      return
    }
    if (zoomPercent === 100) {
      panZoom.zoomBy(2)
    } else {
      panZoom.showActualSize()
    }
  }
  const fitLabel = t('components.native-chat.notes.fit', 'Fit')
  const zoomInLabel = t('components.native-chat.notes.zoomIn', 'Zoom in')
  const zoomLabel = panZoom.isFitted ? fitLabel : `${zoomPercent}%`
  // WCAG 2.5.3: accessible name includes the visible label text.
  const zoomActionLabel = t(
    'components.native-chat.notes.zoomToggleLabel',
    '{{current}} — {{action}}',
    {
      current: zoomLabel,
      action: panZoom.isFitted ? zoomInLabel : fitLabel
    }
  )
  const annotateLabel =
    annotating && !inVideoTab
      ? t('components.native-chat.notes.done', 'Done')
      : !inVideoTab && canAnnotate && notice && !transport
        ? t('components.native-chat.notes.title', 'Notes')
        : t('components.native-chat.notes.annotate', 'Annotate')

  // A video's status takes the notice row; any other sits under the dock.
  const statusBelow = transport ? null : status
  // Over the picture, which keeps its place: above the toolbar, and on a video above its playback bar
  // and message too.
  const listCard = list ? (
    <div className="pointer-events-auto absolute bottom-full left-1/2 mb-2 -translate-x-1/2">
      {list}
    </div>
  ) : null
  const followsPicture = notice === undefined
  const desiredTop = followsPicture
    ? (frozenTop ?? (pictureBottom !== null ? Math.round(pictureBottom + 16) : null))
    : null
  const dockTop = desiredTop === null ? null : Math.max(MEDIA_VIEWER_PAN_INSETS.top + 4, desiredTop)
  const zoomClickZoomsIn = panZoom.isFitted || panZoom.zoom < 1 - 1e-3
  const lockDockPosition = (): void => {
    const dock = dockGroupRef.current
    if (frozenTop === null && followsPicture && dock) {
      // Its place on the stage: before the picture is in, the column around it is at the bottom.
      onFreezeTop?.((dock.parentElement?.offsetTop ?? 0) + dock.offsetTop)
    }
  }

  return (
    <div
      // A note's box is placed clear of what is in here.
      data-native-chat-media-dock=""
      className={cn(
        'pointer-events-none absolute left-1/2 z-20 flex w-full max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col items-center gap-1.5',
        dockTop !== null && 'top-0',
        statusBelow ? 'bottom-1.5' : 'bottom-4'
      )}
    >
      {dockTop !== null ? (
        // Holds the dock at its place under the picture (less the row gap), and gives way only when
        // the dock and whatever status is under it, however many rows, would not fit below.
        <div aria-hidden className="min-h-0" style={{ flex: `0 1 ${dockTop - 6}px` }} />
      ) : null}
      {transport ? status : null}
      {notice !== undefined && !(transport && status) ? (
        // Always there and always one line high, so the row it takes is kept clear of the frame
        // (a capture would read it) and a screen reader hears each change of words.
        <p
          role="status"
          title={notice ?? undefined}
          className={cn(
            'h-6 max-w-[min(32rem,100%)] truncate rounded-lg px-2.5 py-1 text-center text-xs leading-4 text-media-paper-foreground/85',
            notice && 'pointer-events-auto bg-media-surface shadow-floating backdrop-blur-md'
          )}
        >
          {notice ?? ''}
        </p>
      ) : null}
      {transport}
      <div
        ref={dockGroupRef}
        role="group"
        aria-label={
          transport
            ? t('components.native-chat.notes.videoControls', 'Video controls')
            : t('components.native-chat.notes.controls', 'Image controls')
        }
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') {
            lockDockPosition()
          }
        }}
        onPointerDown={lockDockPosition}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') {
            onFreezeTop?.(null)
          }
        }}
        className="pointer-events-auto relative flex items-center gap-1 rounded-xl border border-media-surface-border bg-media-surface p-1 shadow-floating backdrop-blur-md max-[380px]:gap-0"
      >
        {step && step.count > 1 ? (
          <>
            <Button
              type="button"
              // Not `disabled`: a disabled button shows no tooltip, and this one says why.
              aria-disabled={!step.previous}
              onClick={() => step.previous?.()}
              aria-label={t('auto.components.editor.PanZoomImageDialog.previous', 'Previous image')}
              title={
                step.blockedReason ??
                t('auto.components.editor.PanZoomImageDialog.previous', 'Previous image')
              }
              variant="media-dock-ghost"
              size="icon-toolbar"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="min-w-9 px-1 text-center text-xs whitespace-nowrap text-media-paper-foreground/85 tabular-nums">
              {t('components.native-chat.notes.imageIndex', '{{index}} / {{total}}', {
                index: step.index + 1,
                total: step.count
              })}
            </span>
            <Button
              type="button"
              aria-disabled={!step.next}
              onClick={() => step.next?.()}
              aria-label={t('auto.components.editor.PanZoomImageDialog.next', 'Next image')}
              title={
                step.blockedReason ??
                t('auto.components.editor.PanZoomImageDialog.next', 'Next image')
              }
              variant="media-dock-ghost"
              size="icon-toolbar"
            >
              <ChevronRight className="size-4" />
            </Button>
          </>
        ) : null}
        {inVideoTab && annotating ? null : (
          <Button
            type="button"
            variant="media-dock-ghost"
            size="toolbar"
            disabled={!canToggleZoom && !zoomLockedReason}
            aria-disabled={zoomLockedReason ? true : undefined}
            aria-label={zoomActionLabel}
            title={zoomLockedReason ?? zoomActionLabel}
            onClick={() => !zoomLockedReason && toggleZoom()}
          >
            {zoomClickZoomsIn ? (
              <ZoomIn aria-hidden className="size-3.5 max-[380px]:hidden" />
            ) : (
              <ZoomOut aria-hidden className="size-3.5 max-[380px]:hidden" />
            )}
            <span aria-live="polite" className="min-w-7 text-center tabular-nums">
              {zoomLabel}
            </span>
          </Button>
        )}
        {annotateHidden ? null : (
          <Button
            type="button"
            aria-label={annotateLabel}
            aria-pressed={annotating}
            aria-disabled={!canAnnotate}
            title={canAnnotate ? annotateLabel : (annotateReason ?? undefined)}
            onClick={() => canAnnotate && onAnnotate()}
            variant={annotating ? 'media-note' : 'media-dock-cta'}
            size="toolbar-responsive"
          >
            {annotating && !inVideoTab ? (
              <Check aria-hidden className="hidden size-3.5 max-[480px]:block" />
            ) : (
              <MessageSquare aria-hidden className="size-3.5" />
            )}
            <span className="max-[480px]:hidden">{annotateLabel}</span>
            <ShortcutKeyCombo
              // Hidden in place, so no button moves when the list or a note opens.
              className={cn('max-[480px]:hidden', annotating && !escFinishes && 'invisible')}
              size="compact"
              keys={[annotating ? 'Esc' : 'C']}
              onFill={annotating}
            />
          </Button>
        )}
        {transport ? null : listCard}
        {annotating && (noteCount > 0 || list) ? (
          <Button
            type="button"
            onClick={onToggleList}
            aria-expanded={Boolean(list)}
            aria-keyshortcuts="Shift+C"
            aria-label={
              list
                ? t('components.native-chat.notes.hide', 'Hide notes')
                : t('components.native-chat.notes.showNotes', 'Show notes ({{count}})', {
                    count: noteCount
                  })
            }
            variant="media-dock-ghost"
            size="toolbar"
          >
            {t('components.native-chat.notes.title', 'Notes')}
            <span className="tabular-nums">{noteCount}</span>
          </Button>
        ) : null}
        {!inVideoTab && (
          <>
            <NativeChatMediaViewerFileActions
              downloadName={downloadName}
              src={src}
              onOpenInEditor={onOpenInEditor}
              noteCount={noteCount}
            />
            {toolbarActions}
          </>
        )}
      </div>
      {statusBelow}
      {transport ? listCard : null}
    </div>
  )
}

/** Reads the image's natural size off screen, so the viewer can lay it out and draw on it. */
export function NativeChatMediaImageLoader({
  src,
  onLoaded,
  onError
}: {
  src: string
  /** The file is missing or isn't an image: the viewer shows its fallback instead. */
  onError: () => void
  onLoaded: (loaded: { size: { width: number; height: number }; image: HTMLImageElement }) => void
}): React.JSX.Element {
  return (
    <img
      src={src}
      alt=""
      className="hidden"
      onError={onError}
      onLoad={(event) => {
        const image = event.currentTarget
        if (image.naturalWidth > 0) {
          onLoaded({ image, size: { width: image.naturalWidth, height: image.naturalHeight } })
        }
      }}
    />
  )
}
