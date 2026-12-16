import { useRef } from 'react'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, MessageSquare, X, ZoomIn, ZoomOut } from 'lucide-react'
import { hasCustomTitleBar, hasMacTrafficLights } from '@/app-shell/chrome/app-window-chrome'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { NativeChatMediaViewerFileActions } from './NativeChatMediaViewerFileActions'
import type { NativeChatMediaViewerLayout } from './use-native-chat-media-viewer-narrow'
import { NativeChatMediaNotesPanel } from './NativeChatMediaNotesPanel'
import { copyNativeChatNotesText } from './native-chat-notes-copy'
import { nativeChatNotesWithUnadded } from './use-native-chat-notes-delivery'
import { nativeChatNoteTimeDigits } from './native-chat-media-notes'
import type { NativeChatMediaViewerStep } from './native-chat-media-viewport-keys'
import type { NativeChatNotesConfirm, NativeChatNotesEditor } from './use-native-chat-notes-editor'

/** Quiet top bar: title clear of macOS traffic lights, and a single Close button clear of Windows/Linux controls. */
export function NativeChatMediaViewerTopBar({
  title,
  retryImage,
  editor,
  onClose
}: {
  title: string
  retryImage?: () => void
  editor: NativeChatNotesEditor
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isFullScreen = useAppStoreKey('isFullScreen')
  const reserveMacTrafficLights = hasMacTrafficLights && !isFullScreen
  const closeLabel =
    editor.notes.length > 0
      ? t('components.native-chat.notes.closeAndAdd', 'Close and add notes to message')
      : t('components.native-chat.notes.close', 'Close')

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-20 flex h-11 items-center gap-2 pr-3',
        reserveMacTrafficLights ? 'pl-0' : 'pl-4'
      )}
    >
      {reserveMacTrafficLights ? <div className="titlebar-traffic-light-pad" aria-hidden /> : null}
      <div
        className="pointer-events-auto min-w-0 truncate text-xs font-medium text-media-canvas-foreground/80"
        title={title}
      >
        {title}
      </div>
      <div className="flex-1" />
      {retryImage ? (
        <div
          role="status"
          className="pointer-events-auto flex min-w-0 items-center gap-1 text-xs text-media-canvas-foreground"
        >
          <span className="truncate">
            {t('components.native-chat.imageGallery.loadFailed', "Couldn't load {{name}}", {
              name: title
            })}
          </span>
          <Button type="button" variant="media-tool" size="xs" onClick={retryImage}>
            {t('common.retry', 'Retry')}
          </Button>
          {editor.notes.length > 0 || editor.hasUnadded ? (
            <Button
              type="button"
              variant="media-tool"
              size="xs"
              onClick={async () => {
                if (await copyNativeChatNotesText(title, nativeChatNotesWithUnadded(editor))) {
                  toast.success(t('components.native-chat.copyMessage.copied', 'Copied'))
                } else {
                  toast.error(
                    t('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
                  )
                }
              }}
            >
              {t('components.native-chat.notes.copyNotes', 'Copy notes')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <span className="pointer-events-auto">
        <Button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          variant="media-tool"
          size="icon-sm"
        >
          <X className="size-3.5" />
        </Button>
      </span>
      {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" aria-hidden /> : null}
    </div>
  )
}

/** Floating dock anchored below the image (clamped to the stage bottom): step, zoom, Annotate/Done, Notes, Copy, and Download. */
export function NativeChatMediaViewerDock({
  title,
  src,
  panZoom,
  annotating,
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
  notice
}: {
  title: string
  src: string | null
  panZoom: PanZoomViewport
  annotating: boolean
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
}): React.JSX.Element {
  const t = useTranslate()
  const dockWrapperRef = useRef<HTMLDivElement>(null)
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
  const annotateLabel = annotating
    ? t('components.native-chat.notes.done', 'Done')
    : canAnnotate && notice && !transport
      ? t('components.native-chat.notes.title', 'Notes')
      : t('components.native-chat.notes.annotate', 'Annotate')

  const dockMargin = aboveSheet ? '0.75rem' : '1rem'
  const followsPicture = notice === undefined
  const desiredTop = followsPicture
    ? (frozenTop ?? (pictureBottom !== null ? Math.round(pictureBottom + 16) : null))
    : null
  // Dock height is p-1 (0.5rem) + h-7 buttons (1.75rem) + 2px border = 2.25rem + 2px.
  const dockStyle =
    desiredTop !== null
      ? {
          top: `min(calc(100% - ${dockMargin} - 2.25rem - 2px), ${Math.max(48, desiredTop)}px)`
        }
      : undefined
  const zoomClickZoomsIn = panZoom.isFitted || panZoom.zoom < 1 - 1e-3
  // Taller docks with a notice stay bottom-aligned when the notes sheet shrinks the stage.
  const lockDockPosition = (): void => {
    if (frozenTop === null && followsPicture && dockWrapperRef.current) {
      onFreezeTop?.(dockWrapperRef.current.offsetTop)
    }
  }

  return (
    <div
      ref={dockWrapperRef}
      style={dockStyle}
      className={cn(
        'pointer-events-none absolute left-1/2 z-20 flex w-full max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col items-center gap-1.5',
        desiredTop === null && (aboveSheet ? 'bottom-3' : 'bottom-4')
      )}
    >
      {notice !== undefined ? (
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
            <MessageSquare aria-hidden className="size-3.5" />
            <span className="max-[480px]:hidden">{annotateLabel}</span>
            <ShortcutKeyCombo
              className="max-[480px]:hidden"
              size="compact"
              keys={[annotating ? 'Esc' : 'C']}
              onFill={annotating}
            />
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
        <NativeChatMediaViewerFileActions
          title={title}
          src={src}
          onOpenInEditor={onOpenInEditor}
          noteCount={noteCount}
        />
      </div>
    </div>
  )
}

/** Positioned holder for the notes panel (right card on desktop, bottom sheet when narrow). */
export function NativeChatMediaNotesHolder({
  editor,
  layout,
  placementReason,
  onHide,
  onConfirmed,
  onEditorClosed
}: {
  editor: NativeChatNotesEditor
  /** Beside the media, slimmer and flush right beside a video in a mid-width window, or a sheet. */
  layout: NativeChatMediaViewerLayout
  placementReason?: string
  onHide: () => void
  onConfirmed: (reason: NativeChatNotesConfirm['reason']) => void
  onEditorClosed: () => void
}): React.JSX.Element {
  const narrow = layout === 'sheet'
  const compact = layout === 'compact'
  return (
    <div
      className={cn(
        'absolute z-10',
        narrow
          ? 'inset-x-0 bottom-0 flex max-h-[54%] flex-col'
          : compact
            ? 'top-12 right-0 flex max-h-[calc(100%-6rem)]'
            : 'top-12 right-3 flex max-h-[calc(100%-6rem)]'
      )}
    >
      <NativeChatMediaNotesPanel
        editor={editor}
        timeDigits={nativeChatNoteTimeDigits(editor.notes)}
        placementReason={placementReason}
        narrow={narrow}
        compact={compact}
        onHide={onHide}
        onConfirmed={onConfirmed}
        onEditorClosed={onEditorClosed}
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
