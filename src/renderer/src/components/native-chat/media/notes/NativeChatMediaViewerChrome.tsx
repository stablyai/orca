import { ChevronLeft, ChevronRight, Copy, Download, MessageSquare, X } from 'lucide-react'
import { toast } from 'sonner'
import { hasCustomTitleBar, hasMacTrafficLights } from '@/app-shell/chrome/app-window-chrome'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import {
  clipboardImageCopyErrorDescription,
  imageCopyFailedMessage
} from '@/lib/clipboard/images/clipboard-image-copy'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { imageClipboardPngDataUrl } from '@/components/editor/document-images/image-png-export'

export type NativeChatMediaViewerStep = {
  previous: (() => void) | null
  next: (() => void) | null
  index: number
  count: number
  blockedReason: string | null
}

/** Quiet top bar: title clear of macOS traffic lights, and a single Close button clear of Windows/Linux controls. */
export function NativeChatMediaViewerTopBar({
  title,
  noteCount,
  annotating,
  onClose
}: {
  title: string
  noteCount: number
  annotating: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const closeLabel =
    noteCount > 0
      ? t('components.native-chat.notes.closeAndAdd', 'Close and add notes to message')
      : t('components.native-chat.notes.close', 'Close')

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-20 flex h-11 items-center gap-2 pr-3 transition-opacity duration-200',
        hasMacTrafficLights ? 'pl-0' : 'pl-4',
        !annotating &&
          'can-hover:opacity-80 group-hover/media-viewer:opacity-100 group-focus-within/media-viewer:opacity-100'
      )}
    >
      {hasMacTrafficLights ? <div className="titlebar-traffic-light-pad" aria-hidden /> : null}
      <div
        className="pointer-events-auto min-w-0 truncate text-xs font-medium text-media-canvas-foreground/80"
        title={title}
      >
        {title}
      </div>
      <div className="flex-1" />
      <Button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        title={closeLabel}
        variant="media-tool"
        size="icon-sm"
        className="pointer-events-auto"
      >
        <X className="size-3.5" />
      </Button>
      {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" aria-hidden /> : null}
    </div>
  )
}

/** Centered bottom floating dock: step, zoom toggle, Annotate/Done, Notes (when hidden), Copy, and Download. */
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
  offsetForPanel = false,
  onAnnotate,
  onShowNotes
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
  /** Narrow notes sheet covers the bottom; keep the dock reachable above it. */
  aboveSheet?: boolean
  /** Wide notes panel sits on the right; keep the dock centered under the media stage. */
  offsetForPanel?: boolean
  onAnnotate: () => void
  onShowNotes: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const copy = async (): Promise<void> => {
    if (!src) {
      return
    }
    try {
      const image = new Image()
      image.src = src
      await image.decode()
      await window.api.ui.writeClipboardImage(
        await imageClipboardPngDataUrl(
          src,
          { width: image.naturalWidth, height: image.naturalHeight },
          null
        )
      )
      toast.success(t('components.native-chat.notes.copied', 'Copied as PNG'))
    } catch (error) {
      toast.error(imageCopyFailedMessage(), {
        description: clipboardImageCopyErrorDescription(error)
      })
    }
  }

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
  const zoomLabel = panZoom.isFitted
    ? t('components.native-chat.notes.fit', 'Fit')
    : `${zoomPercent}%`
  const zoomActionLabel = panZoom.isFitted
    ? t('components.native-chat.notes.zoomIn', 'Zoom in')
    : t('components.native-chat.notes.fit', 'Fit')
  const annotateLabel = annotating
    ? t('components.native-chat.notes.done', 'Done')
    : t('components.native-chat.notes.annotate', 'Annotate')

  return (
    <div
      className={cn(
        'pointer-events-none absolute z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 justify-center transition-opacity duration-200',
        offsetForPanel ? 'left-[calc(50%-10.75rem)]' : 'left-1/2',
        aboveSheet ? 'bottom-[calc(54%+0.75rem)]' : 'bottom-4',
        !annotating &&
          'can-hover:opacity-80 group-hover/media-viewer:opacity-100 group-focus-within/media-viewer:opacity-100'
      )}
    >
      <div
        role="toolbar"
        aria-label={t('components.native-chat.notes.zoom', 'Zoom')}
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
            <span className="min-w-9 px-1 text-center text-xs whitespace-nowrap text-media-paper-muted tabular-nums">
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
          disabled={!canToggleZoom}
          aria-label={zoomActionLabel}
          title={zoomActionLabel}
          onClick={toggleZoom}
        >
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
        <Button
          type="button"
          onClick={() => void copy()}
          aria-disabled={!src}
          aria-label={t('components.native-chat.notes.copy', 'Copy image')}
          title={t('components.native-chat.notes.copy', 'Copy image')}
          variant="media-dock-ghost"
          size="icon-toolbar"
        >
          <Copy className="size-3.5" />
        </Button>
        <Button
          asChild
          variant="media-dock-ghost"
          size="icon-toolbar"
          aria-disabled={!src}
          className={cn(!src && 'pointer-events-none')}
        >
          <a
            href={src ?? undefined}
            download={title}
            aria-label={t('components.native-chat.notes.download', 'Download')}
            title={t('components.native-chat.notes.download', 'Download')}
          >
            <Download className="size-3.5" />
          </a>
        </Button>
      </div>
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
