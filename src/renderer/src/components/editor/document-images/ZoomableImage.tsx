import { useState, type MouseEvent, type SyntheticEvent } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { PanZoomImageDialog } from './PanZoomImageDialog'

/** Opens the clicked image in the pan and zoom viewer; links, buttons and modified clicks keep their own action. */
export function useImageZoom(): {
  zoomOnClick: (event: MouseEvent<HTMLImageElement>) => void
  openZoom: (event: SyntheticEvent<HTMLImageElement>) => void
  zoomDialog: React.JSX.Element | null
} {
  const t = useTranslate()
  const [zoomed, setZoomed] = useState<{ src: string; title: string } | null>(null)
  const openZoom = (event: SyntheticEvent<HTMLImageElement>): void => {
    const image = event.currentTarget
    if (image.closest('a, button') || !image.naturalWidth) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setZoomed({ src: image.currentSrc, title: image.alt.trim() })
  }
  const zoomOnClick = (event: MouseEvent<HTMLImageElement>): void => {
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      openZoom(event)
    }
  }
  const zoomDialog = zoomed ? (
    <PanZoomImageDialog
      open
      onOpenChange={() => setZoomed(null)}
      src={zoomed.src}
      title={zoomed.title || t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')}
      showTitle
    />
  ) : null
  return { zoomOnClick, openZoom, zoomDialog }
}

export const ZOOMABLE_IMAGE_CLASS = '[&:not(a_*,button_*)]:cursor-zoom-in'

/** An image that opens in the pan and zoom viewer, by click or from the keyboard. */
export function ZoomableImage({
  alt,
  className,
  ...props
}: React.ComponentProps<'img'>): React.JSX.Element {
  const { zoomOnClick, openZoom, zoomDialog } = useImageZoom()
  return (
    <>
      <img
        {...props}
        alt={alt ?? ''}
        role="button"
        tabIndex={0}
        onClick={zoomOnClick}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            openZoom(event)
          }
        }}
        className={cn(
          ZOOMABLE_IMAGE_CLASS,
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className
        )}
      />
      {zoomDialog}
    </>
  )
}
