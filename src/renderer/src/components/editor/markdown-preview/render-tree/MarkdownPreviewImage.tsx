import { createContext, useContext, useEffect, useState } from 'react'
import type { ExtraProps } from 'react-markdown'
import { useLocalImageSrcResult } from '@/components/editor/document-images/useLocalImageSrc'
import {
  reservedImageBoxStyle,
  type ImageBox
} from '@/components/editor/document-images/reserved-image-box'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import type { MarkdownCarouselImageContext } from '../../document-images/markdown-image-carousel-export'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'

const imageSizes = new Map<string, ImageBox>()

export type MarkdownPreviewImageContextValue = {
  imageContext: MarkdownCarouselImageContext
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src?: string) => boolean
}

export const MarkdownPreviewImageContext = createContext<MarkdownPreviewImageContextValue>({
  imageContext: { filePath: '' }
})

export function MarkdownPreviewImage({
  node: _node,
  src,
  alt,
  ...props
}: React.ComponentProps<'img'> & ExtraProps): React.JSX.Element {
  const { imageContext, onModifierClick } = useContext(MarkdownPreviewImageContext)
  // Why: preview images come from document text, so main limits them to the document's roots.
  const {
    src: resolvedSrc,
    cacheKey,
    status
  } = useLocalImageSrcResult(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  // A failed IPC read never gives the image a src that could fire onError.
  useEffect(() => {
    if (cacheKey && status === 'failed') {
      imageSizes.delete(cacheKey)
    }
  }, [cacheKey, status])

  // A tab can outlive its cached blobs. Reserve their space before restoring the scroll offset.
  const [reserved, setReserved] = useState(() => {
    const box = cacheKey ? imageSizes.get(cacheKey) : undefined
    return box ? { cacheKey, box } : null
  })
  const reserve =
    reserved &&
    reserved.cacheKey === cacheKey &&
    status !== 'failed' &&
    props.width == null &&
    props.height == null &&
    !props.style
  return (
    <img
      {...props}
      src={resolvedSrc}
      alt={alt ?? ''}
      style={reserve ? reservedImageBoxStyle(reserved.box) : props.style}
      onLoad={(event) => {
        const { naturalWidth: width, naturalHeight: height } = event.currentTarget
        if (cacheKey && width && height) {
          setWithLRU(imageSizes, cacheKey, { width, height })
        }
        setReserved(null)
        props.onLoad?.(event)
      }}
      onError={(event) => {
        if (cacheKey) {
          imageSizes.delete(cacheKey)
        }
        setReserved(null)
        props.onError?.(event)
      }}
      onClick={(event) => void onModifierClick?.(event, src)}
    />
  )
}
