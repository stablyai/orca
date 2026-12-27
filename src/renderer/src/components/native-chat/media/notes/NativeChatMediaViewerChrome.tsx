import { useLayoutEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, MessageSquare, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { NativeChatMediaViewerFileActions } from './NativeChatMediaViewerFileActions'
import type { NativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
import { NativeChatMediaNotesPanel } from './NativeChatMediaNotesPanel'
import {
  MEDIA_VIEWER_NOTES_BOTTOM_CLEARANCE,
  nativeChatMediaViewerNotesPosition
} from './native-chat-media-viewer-insets'
import { nativeChatNoteTimeDigits } from './native-chat-media-notes'
import type { NativeChatMediaViewerStep } from './native-chat-media-viewport-keys'

/** Stage edge inset reserved for the notes panel in each layout. */
export const MEDIA_VIEWER_STAGE_CLASS: Record<NativeChatMediaViewerLayout, string> = {
  wide: 'right-[21rem]',
  compact: 'right-[260px]',
  sheet: 'bottom-[54%]'
}

/** Floating dock anchored below the image (clamped to the stage bottom): step, zoom, Annotate/Done, Notes, Copy, and Download. */
export function NativeChatMediaViewerDock({
  downloadName,
  src,
  panZoom,
  inVideoTab = false,
  annotating,
  escFinishes,
  canAnnotate,
  panelHidden,
  noteCount,
  step,
  annotateReason,
  annotateHidden,
  aboveSheet = false,
  pictureBottom = null,
  frozenTop = null,
  onFreezeTop,
  onAnnotate,
  onShowNotes,
  onOpenInEditor,
  zoomLockedReason = null,
  transport = null,
  notice,
  status = null,
  onControlsWidthChange
}: {
  downloadName: string
  src: string | null
  inVideoTab?: boolean
  panZoom: PanZoomViewport
  annotating: boolean
  /** Esc finishes now, rather than closing an open note or the list first. */
  escFinishes: boolean
  canAnnotate: boolean
  panelHidden: boolean
  noteCount: number
  step: NativeChatMediaViewerStep | null
  annotateReason: string | null
  annotateHidden: boolean
  /** Narrow notes sheet covers the bottom; keep a tighter 12px margin above it. */
  aboveSheet?: boolean
  /** Stage-relative Y coordinate of the rendered picture bottom, so short images keep the dock nearby. */
  pictureBottom?: number | null
  /** Locked top coordinate while the pointer is using the dock, so stepping or zooming never shifts buttons under it. */
  frozenTop?: number | null
  onFreezeTop?: (top: number | null) => void
  onAnnotate: () => void
  onShowNotes: () => void
  /** A video opened from a link: its editor tab, in place of Copy and Download. */
  onOpenInEditor?: () => void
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
  /** Reports the dock button bar's width so the wide notes panel stays clear of it. */
  onControlsWidthChange?: (width: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const dockGroupRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (onControlsWidthChange && panZoom.isFitted) {
      onControlsWidthChange(dockGroupRef.current?.offsetWidth ?? 0)
    }
  })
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
  const followsPicture = notice === undefined
  const desiredTop = followsPicture
    ? (frozenTop ?? (pictureBottom !== null ? Math.round(pictureBottom + 16) : null))
    : null
  const dockTop = desiredTop === null ? null : Math.max(48, desiredTop)
  const zoomClickZoomsIn = panZoom.isFitted || panZoom.zoom < 1 - 1e-3
  // Taller docks with a notice stay bottom-aligned when the notes sheet shrinks the stage.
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
        aboveSheet ? 'bottom-3' : statusBelow ? 'bottom-1.5' : 'bottom-4'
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
        className="pointer-events-auto flex items-center gap-1 rounded-xl border border-media-surface-border bg-media-surface p-1 shadow-floating backdrop-blur-md"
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
              <ZoomIn aria-hidden className="size-3.5" />
            ) : (
              <ZoomOut aria-hidden className="size-3.5" />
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
            {annotating && !inVideoTab ? null : (
              <MessageSquare aria-hidden className="size-3.5" />
            )}
            <span className={annotating ? undefined : 'max-[480px]:hidden'}>{annotateLabel}</span>
            {annotating && !escFinishes ? null : (
              <ShortcutKeyCombo
                className="max-[480px]:hidden"
                size="compact"
                keys={[annotating ? 'Esc' : 'C']}
                onFill={annotating}
              />
            )}
          </Button>
        )}
        {panelHidden ? (
          <Button
            type="button"
            onClick={onShowNotes}
            aria-label={t('components.native-chat.notes.showNotes', 'Show notes ({{count}})', {
              count: noteCount
            })}
            variant="media-dock-ghost"
            size="toolbar"
          >
            {t('components.native-chat.notes.title', 'Notes')}
            <span className="tabular-nums">{noteCount}</span>
          </Button>
        ) : null}
        {!inVideoTab && (
          <NativeChatMediaViewerFileActions
            downloadName={downloadName}
            src={src}
            onOpenInEditor={onOpenInEditor}
            noteCount={noteCount}
          />
        )}
      </div>
      {statusBelow}
    </div>
  )
}

/** Positioned holder for the notes panel (right card on desktop, bottom sheet when narrow). */
export function NativeChatMediaNotesHolder({
  editor,
  layout,
  stage,
  ...panel
}: Omit<
  React.ComponentProps<typeof NativeChatMediaNotesPanel>,
  'timeDigits' | 'narrow' | 'compact'
> & {
  /** Beside the media, slimmer and flush right beside a video in a mid-width window, or a sheet. */
  layout: NativeChatMediaViewerLayout
  stage?: {
    panZoom: PanZoomViewport
    contentSize: { width: number; height: number } | null
    dockWidth?: number
    hasTransport?: boolean
  }
}): React.JSX.Element {
  const narrow = layout === 'sheet'
  const compact = layout === 'compact'
  const beside = stage
    ? nativeChatMediaViewerNotesPosition(
        layout === 'wide',
        stage.panZoom,
        stage.contentSize,
        stage.dockWidth,
        stage.hasTransport
      )
    : null
  const style: React.CSSProperties | undefined = beside
    ? {
        left: beside.left,
        top: beside.top,
        maxHeight: `calc(100% - ${beside.top + MEDIA_VIEWER_NOTES_BOTTOM_CLEARANCE}px)`
      }
    : undefined
  return (
    <div
      style={style}
      className={cn(
        'absolute z-10 flex flex-col',
        narrow
          ? 'inset-x-0 bottom-0 max-h-[54%]'
          : compact
            ? 'top-12 right-0 max-h-[calc(100%-6rem)]'
            : beside
              ? ''
              : 'top-[52px] right-3 max-h-[calc(100%-7.75rem)]'
      )}
    >
      <NativeChatMediaNotesPanel
        editor={editor}
        timeDigits={nativeChatNoteTimeDigits(editor.notes)}
        {...panel}
        narrow={narrow}
        compact={compact}
      />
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
