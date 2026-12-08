import { useEffect, useState } from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { useTranslate } from '@/i18n/use-translate'

export default function TerminalInlineImagePreviewDialog({
  canvas,
  onClose
}: {
  canvas: HTMLCanvasElement
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [result, setResult] = useState<{ canvas: HTMLCanvasElement; src: string | null }>()
  const src = result?.canvas === canvas ? result.src : undefined
  useEffect(() => {
    let cancelled = false
    let url: string | null = null
    void new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      .then((blob) => {
        if (!cancelled) {
          url = blob ? URL.createObjectURL(blob) : null
          setResult({ canvas, src: url })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResult({ canvas, src: null })
        }
      })
    return () => {
      cancelled = true
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [canvas])

  return (
    <PanZoomImageDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      src={src}
      title={t('components.terminalPane.inlineImagePreview.title', 'Terminal image')}
      showTitle
      allowImageCopy={false}
      fallback={
        <span className="text-sm text-muted-foreground">
          {src === undefined
            ? t('components.terminalPane.inlineImagePreview.preparing', 'Preparing image…')
            : t(
                'components.terminalPane.inlineImagePreview.unavailable',
                'Image preview unavailable'
              )}
        </span>
      }
    />
  )
}
