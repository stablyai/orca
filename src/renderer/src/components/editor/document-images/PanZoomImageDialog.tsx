import React, { useRef, useState } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Maximize,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import {
  clipboardImageCopyErrorDescription,
  imageCopyFailedMessage
} from '@/lib/clipboard/images/clipboard-image-copy'
import { IMAGE_VIEWER_ZOOM_STEP } from '../viewer-viewport/image-viewer-zoom'
import { imageClipboardPngDataUrl } from './image-png-export'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { PanZoomImageSurface } from './PanZoomImageSurface'
import { usePanZoomViewport } from '../viewer-viewport/use-pan-zoom-viewport'
import { useViewerZoomCommands } from '../viewer-viewport/use-viewer-zoom-commands'
import { useImagePreviewCloseShortcut } from '../viewer-viewport/use-image-preview-close-shortcut'

type PanZoomImageCanvasSharedProps = {
  src: string | null | undefined
  /** For an image with no intrinsic size, like an SVG sized only by its viewBox; read on load otherwise. */
  size?: PanZoomSize | null
  title: string
  /** Shows the title in the corner; otherwise only screen readers hear it. */
  showTitle?: boolean
  background?: string
  /** Shown instead of the image while it has no source or after it fails to load. */
  fallback?: React.ReactNode
  /** Shown over the image from when it has a source until it loads or fails, e.g. while a remote
   *  image downloads; the image stays mounted underneath so it can load. */
  loadingFallback?: React.ReactNode
  toolbarActions?: React.ReactNode
  /** In a set of images: steps back or on, by the toolbar arrows or ← and →. Null at that end; both
   *  omitted for a lone image, which shows no arrows. */
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
  /** Beside the arrows, e.g. the set's position. */
  stepStatus?: React.ReactNode
  /** Steps across a chat's images: keeps room for the title and wraps toolbar controls on narrow windows. */
  gallery?: boolean
  canCopy?: boolean
  canDownload?: boolean
  downloadSrc?: string | null
  downloadFilename?: string
  /** The image failed to load or decode; it shows `fallback` from then on. */
  onImageError?: () => void
  /** The shown image finished loading, e.g. to offer Copy only once it is on screen. */
  onImageLoad?: () => void
}

type PanZoomImageDialogProps = Omit<
  React.ComponentProps<typeof DialogContent>,
  'children' | 'className' | 'showCloseButton' | 'onOpenAutoFocus' | 'size' | 'surface'
> &
  PanZoomImageCanvasSharedProps & {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Identifies the image shown when its source can repeat: two equal URLs still start fitted. */
    imageKey?: string
    /** Stays mounted while images change, e.g. a live region that announces each step. */
    liveContent?: React.ReactNode
  }

export async function copyImageAsPng(
  src: string,
  size: PanZoomSize,
  background: string | undefined
): Promise<void> {
  try {
    await window.api.ui.writeClipboardImage(
      await imageClipboardPngDataUrl(src, size, background ?? null)
    )
    toast.success(translate('auto.components.editor.PanZoomImageDialog.copiedPng', 'Copied as PNG'))
  } catch (error) {
    toast.error(imageCopyFailedMessage(), {
      description: clipboardImageCopyErrorDescription(error)
    })
  }
}

function ToolbarButton({
  label,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function PanZoomImageDialog({
  open,
  onOpenChange,
  src,
  size,
  title,
  showTitle = false,
  background,
  fallback,
  loadingFallback,
  toolbarActions,
  onPrevious,
  onNext,
  imageKey,
  stepStatus,
  liveContent,
  gallery = false,
  canCopy = true,
  canDownload = false,
  downloadSrc,
  downloadFilename,
  onImageError,
  onImageLoad,
  onCloseAutoFocus,
  onKeyDown,
  busy,
  ref: forwardedRef,
  ...contentProps
}: PanZoomImageDialogProps): React.JSX.Element {
  const openerRef = useRef<Element | null>(null)
  const close = () => onOpenChange(false)
  const ref = useComposedRefs(useImagePreviewCloseShortcut(close, open, busy), forwardedRef)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        {...contentProps}
        ref={ref}
        busy={busy}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          const step =
            event.key === 'ArrowLeft' ? onPrevious : event.key === 'ArrowRight' ? onNext : undefined
          if (
            step &&
            !event.defaultPrevented &&
            !event.altKey &&
            !event.metaKey &&
            !event.ctrlKey
          ) {
            event.preventDefault()
            step()
          }
        }}
        showCloseButton={false}
        surface="media"
        onOpenAutoFocus={(event) => {
          // Dialogs without triggers need an explicit opener for focus restoration.
          openerRef.current = document.activeElement
          // Toolbar focus opens a tooltip that would consume the first Escape.
          if (event.currentTarget instanceof HTMLElement) {
            event.preventDefault()
            event.currentTarget.focus()
          }
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (event.defaultPrevented) {
            return
          }
          event.preventDefault()
          const opener = openerRef.current
          // Do not reclaim focus from a replacement modal.
          if (
            opener instanceof HTMLElement &&
            opener.isConnected &&
            useAppStore.getState().activeModal === 'none'
          ) {
            opener.focus({ preventScroll: true })
          }
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {/* Mount with dialog content, and again per image, so each starts fitted. */}
        <PanZoomImageCanvas
          key={imageKey ?? src ?? title}
          src={src}
          size={size}
          title={title}
          showTitle={showTitle}
          background={background}
          fallback={fallback}
          loadingFallback={loadingFallback}
          toolbarActions={toolbarActions}
          onPrevious={onPrevious}
          onNext={onNext}
          stepStatus={stepStatus}
          gallery={gallery}
          canCopy={canCopy}
          canDownload={canDownload}
          downloadSrc={downloadSrc}
          downloadFilename={downloadFilename}
          onImageError={onImageError}
          onImageLoad={onImageLoad}
          onClose={close}
          closeOnBackdrop={!busy}
        />
        {liveContent}
      </DialogContent>
    </Dialog>
  )
}

function PanZoomImageCanvas({
  src,
  size,
  title,
  showTitle,
  background,
  fallback,
  loadingFallback,
  toolbarActions,
  onPrevious,
  onNext,
  stepStatus,
  gallery,
  canCopy,
  canDownload,
  downloadSrc,
  downloadFilename,
  onImageError,
  onImageLoad,
  onClose,
  closeOnBackdrop
}: PanZoomImageCanvasSharedProps & {
  onClose: () => void
  closeOnBackdrop: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<{ src: string; size: PanZoomSize } | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  // The source whose load or error last fired: until then the image is still on its way.
  const [settledSrc, setSettledSrc] = useState<string | null>(null)
  const imageSrc = src && src !== failedSrc ? src : null
  const loading = loadingFallback !== undefined && imageSrc !== null && imageSrc !== settledSrc
  const content = size ?? (loaded && loaded.src === imageSrc ? loaded.size : null)
  const downloadLabel = t('components.native-chat.notes.download', 'Download')
  const rawDownloadSrc = downloadSrc !== undefined ? downloadSrc : imageSrc
  const downloadReady = Boolean(imageSrc && (settledSrc === imageSrc || size))
  const safeDownloadHref =
    canDownload &&
    downloadReady &&
    rawDownloadSrc &&
    /^(?:blob:|data:image\/|https?:)/i.test(rawDownloadSrc)
      ? rawDownloadSrc
      : null
  const downloadName = downloadFilename?.trim() || title
  // Fitted images stay clear of the toolbar row above them.
  const panZoom = usePanZoomViewport({
    content,
    fitPadding: 96,
    actualSizeClickZoom: 2,
    zoomedDragPans: true,
    onClickOutsideContent: closeOnBackdrop ? onClose : undefined
  })
  useViewerZoomCommands(panZoom, 'popup')

  return (
    <>
      <PanZoomImageSurface
        panZoom={panZoom}
        src={imageSrc}
        alt={title}
        content={content}
        className="absolute inset-0"
        background={background}
        backdrop
        fallback={fallback}
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget
          if (imageSrc && width > 0 && height > 0) {
            setLoaded({ src: imageSrc, size: { width, height } })
          }
          if (imageSrc) {
            setSettledSrc(imageSrc)
            onImageLoad?.()
          }
        }}
        onError={() => {
          setSettledSrc(imageSrc)
          setFailedSrc(imageSrc)
          onImageError?.()
        }}
      />
      {loading ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {loadingFallback}
        </div>
      ) : null}
      {/* These dialogs can open outside the app tooltip provider. */}
      <TooltipProvider>
        {/* Below the titlebar, clear of native window controls. */}
        <div
          className={cn(
            'pointer-events-none absolute inset-x-3 top-12 flex items-start gap-3',
            // Narrow windows move the toolbar under the title rather than squeeze the name away.
            gallery && 'flex-wrap justify-end'
          )}
        >
          {showTitle ? (
            <span
              aria-hidden
              // A hit target, so a click on the title never reaches the canvas and closes it.
              className={cn(
                'pointer-events-auto truncate rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground shadow-xs',
                gallery ? 'mr-auto min-w-[10ch]' : 'min-w-0'
              )}
            >
              {title}
            </span>
          ) : null}
          <div className="pointer-events-auto ml-auto flex shrink-0 items-center gap-0.5 rounded-md border border-border bg-background p-0.5 shadow-xs">
            {onPrevious !== undefined || onNext !== undefined ? (
              <>
                <ToolbarButton
                  label={t('auto.components.editor.PanZoomImageDialog.previous', 'Previous image')}
                  data-image-step="previous"
                  disabled={!onPrevious}
                  onClick={() => onPrevious?.()}
                >
                  <ChevronLeft />
                </ToolbarButton>
                <ToolbarButton
                  label={t('auto.components.editor.PanZoomImageDialog.next', 'Next image')}
                  data-image-step="next"
                  disabled={!onNext}
                  onClick={() => onNext?.()}
                >
                  <ChevronRight />
                </ToolbarButton>
                {stepStatus}
                <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
              </>
            ) : null}
            <ToolbarButton
              label={t('auto.components.editor.PanZoomImageDialog.zoomOut', 'Zoom out')}
              disabled={!panZoom.canZoomOut}
              onClick={() => panZoom.zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)}
            >
              <ZoomOut />
            </ToolbarButton>
            <ToolbarButton
              label={t('auto.components.editor.PanZoomImageDialog.zoomIn', 'Zoom in')}
              disabled={!panZoom.canZoomIn}
              onClick={() => panZoom.zoomBy(IMAGE_VIEWER_ZOOM_STEP)}
            >
              <ZoomIn />
            </ToolbarButton>
            <ToolbarButton
              label={t('auto.components.editor.PanZoomImageDialog.fit', 'Fit to screen')}
              disabled={panZoom.isFitted}
              onClick={panZoom.fit}
            >
              <Maximize />
            </ToolbarButton>
            <ToolbarButton
              label={t('auto.components.editor.PanZoomImageDialog.copyPng', 'Copy as PNG')}
              disabled={!canCopy || !imageSrc || !content}
              onClick={() =>
                canCopy && imageSrc && content && void copyImageAsPng(imageSrc, content, background)
              }
            >
              <Copy />
            </ToolbarButton>
            {canDownload ? (
              safeDownloadHref ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <a
                      href={safeDownloadHref}
                      download={downloadName}
                      aria-label={downloadLabel}
                      rel={/^https?:/i.test(safeDownloadHref) ? 'noopener noreferrer' : undefined}
                      className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }))}
                    >
                      <Download />
                    </a>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={4}>
                    {downloadLabel}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <ToolbarButton label={downloadLabel} disabled>
                  <Download />
                </ToolbarButton>
              )
            ) : null}
            {toolbarActions}
            <ToolbarButton
              label={t('auto.components.editor.PanZoomImageDialog.close', 'Close')}
              onClick={onClose}
            >
              <X />
            </ToolbarButton>
          </div>
        </div>
      </TooltipProvider>
    </>
  )
}
