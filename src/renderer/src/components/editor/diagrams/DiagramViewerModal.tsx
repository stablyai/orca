import React, { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PanZoomSize } from '../../../../../shared/document-preview/pan-zoom-view'
import { svgMarkupDataUri } from '../../../../../shared/file-preview/svg-document'
import { PanZoomImageDialog } from '../document-images/PanZoomImageDialog'
import { appStoreActions } from '@/store/actions'

function readSvgImage(svg: string): { xml: string; size: PanZoomSize } | null {
  // HTML-serialized sanitized SVG can contain &nbsp;, which XML image documents reject.
  const element = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg')
  const [, , width, height] = (element?.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (!element || !(width > 0 && height > 0)) {
    return null
  }
  return {
    xml: new XMLSerializer().serializeToString(element),
    size: { width, height }
  }
}

export default function DiagramViewerModal(): React.JSX.Element {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const svg = typeof modalData.svg === 'string' ? modalData.svg : ''
  const background = typeof modalData.background === 'string' ? modalData.background : undefined
  const image = useMemo(() => readSvgImage(svg), [svg])
  const url = useMemo(() => (image ? svgMarkupDataUri(image.xml) : null), [image])

  return (
    <PanZoomImageDialog
      open
      onOpenChange={(open) => !open && closeModal()}
      src={url}
      size={image?.size}
      title={t('auto.components.editor.DiagramViewerModal.title', 'Diagram')}
      background={background}
    />
  )
}
