import { useState, type MouseEvent } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { PanZoomImageDialog } from './PanZoomImageDialog'

export function useMarkdownImageZoom() {
  const t = useTranslate()
  const [image, setImage] = useState<{ src: string; title: string } | null>(null)

  function onImageClick(event: MouseEvent<HTMLElement>): void {
    const target = event.target
    if (
      !(target instanceof HTMLImageElement) ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !event.currentTarget.contains(target) ||
      target.closest('a, button, [data-orca-image-carousel]') ||
      !target.complete ||
      !target.naturalWidth ||
      !target.currentSrc
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // Reuse the document's resolved URL, including local and remote file blobs.
    setImage({ src: target.currentSrc, title: target.alt.trim() || target.title.trim() })
  }

  const imageDialog = image ? (
    <PanZoomImageDialog
      open
      src={image.src}
      title={image.title || t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')}
      showTitle
      onOpenChange={(open) => {
        if (!open) {
          setImage(null)
        }
      }}
    />
  ) : null

  return { onImageClick, imageDialog }
}
