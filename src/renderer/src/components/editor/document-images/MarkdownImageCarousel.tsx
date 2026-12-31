import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, ImageOff, Loader2, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'
import { cn } from '@/lib/class-names'
import type { MarkdownCarouselImage } from '#shared/markdown/markdown-carousel'
import {
  markdownImageCarouselExports,
  resolveDocumentCarouselSrc,
  type MarkdownCarouselImageContext
} from './markdown-image-carousel-export'
import { PanZoomImageDialog } from './PanZoomImageDialog'
import type { LocalImageSrcStatus } from './local-image-src-status'
import { useLocalImageSrcResult } from './useLocalImageSrc'

type NonEmptyCarouselImages = [MarkdownCarouselImage, ...MarkdownCarouselImage[]]

type MarkdownImageCarouselProps = {
  images: NonEmptyCarouselImages
  exportContext?: MarkdownCarouselImageContext
  renderImage: (image: MarkdownCarouselImage) => ReactNode
  overlayAction?: ReactNode
  activeIndex?: number
  onActiveIndexChange?: (index: number) => void
  className?: string
}

const SLIDE_IMAGE_CLASS = 'block max-h-96 w-auto max-w-full rounded-sm object-contain'

export function MarkdownImageCarousel({
  images,
  exportContext,
  renderImage,
  overlayAction,
  activeIndex: controlledIndex,
  onActiveIndexChange,
  className
}: MarkdownImageCarouselProps): React.JSX.Element {
  const t = useTranslate()
  const [uncontrolledIndex, setUncontrolledIndex] = useState(0)
  const active = Math.max(0, Math.min(controlledIndex ?? uncontrolledIndex, images.length - 1))
  const image = images[active] ?? images[0]
  const caption = image.title?.trim() || image.alt.trim()

  const step = (delta: number): void => {
    const next = (active + delta + images.length) % images.length
    if (controlledIndex === undefined) {
      setUncontrolledIndex(next)
    }
    onActiveIndexChange?.(next)
  }

  return (
    <div
      ref={
        exportContext
          ? (element) => {
              if (element) {
                markdownImageCarouselExports.set(element, { images, imageContext: exportContext })
              }
            }
          : undefined
      }
      data-orca-image-carousel={exportContext ? 'true' : undefined}
      role="region"
      aria-roledescription={t(
        'auto.components.editor.MarkdownImageCarousel.roledescription',
        'carousel'
      )}
      aria-label={t('auto.components.editor.MarkdownImageCarousel.label', 'Image carousel')}
      tabIndex={images.length > 1 ? 0 : undefined}
      onKeyDown={(event) => {
        if (
          images.length <= 1 ||
          (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
          event.defaultPrevented ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        step(event.key === 'ArrowLeft' ? -1 : 1)
      }}
      className={cn(
        'group/carousel relative my-3 flex min-w-0 flex-col items-center gap-2 rounded-md border border-border bg-background/60 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
    >
      {overlayAction ? (
        <div
          data-orca-export-hide="true"
          className="absolute top-2 right-2 z-10 opacity-0 transition-opacity group-hover/carousel:opacity-100 group-focus-within/carousel:opacity-100"
        >
          {overlayAction}
        </div>
      ) : null}
      <div className="flex min-h-24 w-full items-center justify-center">
        <Fragment key={`${active}:${image.src}`}>{renderImage(image)}</Fragment>
      </div>
      {caption ? (
        <p className="m-0 max-w-full truncate text-center text-xs text-muted-foreground">
          {caption}
        </p>
      ) : null}
      {images.length > 1 ? (
        <div className="flex items-center gap-2" data-orca-export-hide="true">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('auto.components.editor.PanZoomImageDialog.previous', 'Previous image')}
            onClick={() => step(-1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          {/* Omit aria-live here: Radix hideOthers descends into .ProseMirror to spare live regions and mutates sibling nodes. */}
          <span className="text-xs text-muted-foreground tabular-nums">
            {active + 1} / {images.length}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('auto.components.editor.PanZoomImageDialog.next', 'Next image')}
            onClick={() => step(1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function useDocumentCarouselImageSrc(
  imageSrc: string,
  imageContext: MarkdownCarouselImageContext
): { src: string | undefined; status: LocalImageSrcStatus } {
  const { src, status } = useLocalImageSrcResult(
    resolveDocumentCarouselSrc(imageSrc, imageContext) ?? undefined,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  return { src: status === 'ready' ? src : undefined, status }
}

function DocumentCarouselSlideImage({
  image,
  imageContext,
  onModifierClick,
  onExpand
}: {
  image: MarkdownCarouselImage
  imageContext: MarkdownCarouselImageContext
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src: string) => boolean
  onExpand: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const { src: effectiveSrc, status } = useDocumentCarouselImageSrc(image.src, imageContext)

  if (status === 'failed' || (effectiveSrc !== undefined && effectiveSrc === failedSrc)) {
    return (
      <div className="flex flex-col items-center justify-center gap-1.5 py-6 text-center text-muted-foreground">
        <ImageOff className="size-5" aria-hidden="true" />
        <span className="text-xs">
          {t('auto.components.editor.MarkdownImageCarousel.unavailable', 'Image unavailable')}
        </span>
      </div>
    )
  }

  return (
    <img
      src={effectiveSrc}
      alt={image.alt}
      title={image.title}
      className={cn(SLIDE_IMAGE_CLASS, effectiveSrc && 'cursor-zoom-in')}
      onError={() => effectiveSrc && setFailedSrc(effectiveSrc)}
      onClick={(event) => {
        if (onModifierClick?.(event, image.src) || !effectiveSrc) {
          return
        }
        event.stopPropagation()
        onExpand()
      }}
    />
  )
}

function DocumentCarouselLightbox({
  onOpenChange,
  images,
  active,
  onActiveChange,
  imageContext
}: {
  onOpenChange: (open: boolean) => void
  images: NonEmptyCarouselImages
  active: number
  onActiveChange: (next: number) => void
  imageContext: MarkdownCarouselImageContext
}): React.JSX.Element {
  const t = useTranslate()
  const image = images[active] ?? images[0]
  const { src, status } = useDocumentCarouselImageSrc(image.src, imageContext)
  const spinner = <Loader2 className="size-5 animate-spin text-muted-foreground" />
  const multi = images.length > 1
  const dialogRef = useRef<HTMLDivElement>(null)
  const stepFocus = useRef<'previous' | 'next' | null>(null)

  // PanZoom remounts the canvas and its toolbar per image to reset zoom.
  // Keep the keyboard user's place without moving focus for pointer steps.
  useLayoutEffect(() => {
    const direction = stepFocus.current
    stepFocus.current = null
    const dialog = dialogRef.current
    if (!direction || !dialog) {
      return
    }
    const focused = document.activeElement
    if (focused === document.body || focused === dialog || !focused?.isConnected) {
      dialog
        .querySelector<HTMLButtonElement>(`[data-image-step="${direction}"]:not(:disabled)`)
        ?.focus({ preventScroll: true })
    }
  }, [active])

  const step = (delta: number): void => {
    const focused = document.activeElement
    const direction =
      focused instanceof HTMLButtonElement &&
      dialogRef.current?.contains(focused) &&
      focused.matches(':focus-visible')
        ? focused.dataset.imageStep
        : undefined
    stepFocus.current = direction === 'previous' || direction === 'next' ? direction : null
    onActiveChange((active + delta + images.length) % images.length)
  }

  return (
    <PanZoomImageDialog
      ref={dialogRef}
      open
      onOpenChange={onOpenChange}
      src={src}
      imageKey={`${active}:${image.src}`}
      title={
        image.title?.trim() ||
        image.alt.trim() ||
        t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')
      }
      showTitle
      onPrevious={multi ? () => step(-1) : undefined}
      onNext={multi ? () => step(1) : undefined}
      stepStatus={
        multi ? (
          <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
            {active + 1} / {images.length}
          </span>
        ) : undefined
      }
      loadingFallback={spinner}
      fallback={
        status === 'loading' ? (
          spinner
        ) : (
          <span role="status" className="text-sm text-muted-foreground">
            {t('auto.components.editor.MarkdownImageCarousel.unavailable', 'Image unavailable')}
          </span>
        )
      }
    />
  )
}

/** Shared carousel for desktop Markdown preview and rich editor, with local/remote resolution, PDF export, and PanZoom lightbox. */
export function DocumentMarkdownImageCarousel({
  images,
  imageContext,
  onModifierClick,
  className
}: {
  images: NonEmptyCarouselImages
  imageContext: MarkdownCarouselImageContext
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src: string) => boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [index, setIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const active = Math.max(0, Math.min(index, images.length - 1))

  return (
    <>
      <MarkdownImageCarousel
        images={images}
        exportContext={imageContext}
        activeIndex={active}
        onActiveIndexChange={setIndex}
        className={className}
        overlayAction={
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t('auto.components.sidebar.MarkdownImageLightbox.expand', 'Expand image')}
            onClick={() => setLightboxOpen(true)}
          >
            <Maximize2 aria-hidden="true" />
          </Button>
        }
        renderImage={(image) => (
          <DocumentCarouselSlideImage
            image={image}
            imageContext={imageContext}
            onModifierClick={onModifierClick}
            onExpand={() => setLightboxOpen(true)}
          />
        )}
      />
      {/* Portal outside .ProseMirror so Radix focus guards never trigger ProseMirror's DOM observer. */}
      {lightboxOpen
        ? createPortal(
            <DocumentCarouselLightbox
              onOpenChange={setLightboxOpen}
              images={images}
              active={active}
              onActiveChange={setIndex}
              imageContext={imageContext}
            />,
            document.body
          )
        : null}
    </>
  )
}
