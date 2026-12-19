import { useEffect, useRef, useState } from 'react'
import { PanZoomImageDialog } from '@/components/editor/document-images/PanZoomImageDialog'
import { useTranslate } from '@/i18n/use-translate'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'

export default function TerminalInlineImagePreviewDialog({
  canvas,
  onClose,
  onRestoreFocus
}: {
  canvas: HTMLCanvasElement
  onClose: () => void
  onRestoreFocus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const dismissed = useRef(false)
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
          dismissed.current = true
          onClose()
        }
      }}
      onCloseAutoFocus={(event) => {
        restoreFocusOnClose(event, () => {
          // A tab switch or pane teardown can unmount the dialog without a dismissal.
          if (dismissed.current) {
            onRestoreFocus()
          }
        })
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
