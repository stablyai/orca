import { createContext, useContext } from 'react'
import type { ExtraProps } from 'react-markdown'
import { useLocalImageSrc } from '../../document-images/useLocalImageSrc'
import type { MarkdownCarouselImageContext } from '../../document-images/markdown-image-carousel-export'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'
import { markdownImageThemeOnly } from './markdown-theme-only-image'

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
  const resolvedSrc = useLocalImageSrc(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  return (
    <img
      data-theme-only={markdownImageThemeOnly(src)}
      {...props}
      src={resolvedSrc}
      alt={alt ?? ''}
      onClick={(event) => void onModifierClick?.(event, src)}
    />
  )
}
