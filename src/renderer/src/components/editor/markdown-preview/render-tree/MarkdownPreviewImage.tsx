import { createContext, useContext, useState } from 'react'
import type { ExtraProps } from 'react-markdown'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import { useLocalImageSrcResult } from '../../document-images/useLocalImageSrc'
import type { MarkdownCarouselImageContext } from '../../document-images/markdown-image-carousel-export'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'

export type MarkdownPreviewImageContextValue = {
  imageContext: MarkdownCarouselImageContext
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src?: string) => boolean
}

export const MarkdownPreviewImageContext = createContext<MarkdownPreviewImageContextValue>({
  imageContext: { filePath: '' }
})

// A remounted preview restores its scroll offset before local diagrams finish loading.
const placeholders = new Map<string, React.CSSProperties>()

export function MarkdownPreviewImage({
  node: _node,
  src,
  alt,
  ...props
}: React.ComponentProps<'img'> & ExtraProps): React.JSX.Element {
  const { imageContext, onModifierClick } = useContext(MarkdownPreviewImageContext)
  // Why: preview images come from document text, so main limits them to the document's roots.
  const image = useLocalImageSrcResult(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  const explicitWidth = props.width ?? props.style?.width
  const explicitHeight = props.height ?? props.style?.height
  const key = explicitWidth == null && explicitHeight == null ? image.cacheKey : null
  // Even a cached blob URL can lack intrinsic dimensions during the first layout.
  const [settledSrc, setSettledSrc] = useState<string | null>(null)
  const placeholder =
    key && image.status !== 'failed' && image.src !== settledSrc ? placeholders.get(key) : undefined
  return (
    <img
      {...props}
      src={image.src}
      style={placeholder ? { ...placeholder, ...props.style } : props.style}
      onLoad={(event) => {
        const { naturalWidth: width, naturalHeight: height } = event.currentTarget
        if (key && image.src) {
          setSettledSrc(image.src)
        }
        if (key && width && height) {
          setWithLRU(placeholders, key, {
            display: 'inline-block',
            overflow: 'hidden',
            width,
            aspectRatio: `${width} / ${height}`
          })
        }
        props.onLoad?.(event)
      }}
      onError={(event) => {
        if (key && image.src) {
          placeholders.delete(key)
          setSettledSrc(image.src)
        }
        props.onError?.(event)
      }}
      alt={alt ?? ''}
      onClick={(event) => void onModifierClick?.(event, src)}
    />
  )
}
