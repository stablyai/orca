import { createContext, useContext } from 'react'
import type { ExtraProps } from 'react-markdown'
import { isExternalUrl, useLocalImageSrc } from '../../document-images/useLocalImageSrc'
import type { MarkdownCarouselImageContext } from '../../document-images/markdown-image-carousel-export'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'

export type MarkdownPreviewImageContextValue = {
  imageContext: MarkdownCarouselImageContext
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src?: string) => boolean
}

export const MarkdownPreviewImageContext = createContext<MarkdownPreviewImageContextValue>({
  imageContext: { filePath: '' }
})

// Why: preview images come from document text, so main limits them to the document's roots.
function useMarkdownPreviewImageSrc(src: string | undefined): string | undefined {
  const { imageContext } = useContext(MarkdownPreviewImageContext)
  return useLocalImageSrc(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
}

export function MarkdownPreviewImage({
  node: _node,
  src,
  alt,
  ...props
}: React.ComponentProps<'img'> & ExtraProps): React.JSX.Element {
  const { onModifierClick } = useContext(MarkdownPreviewImageContext)
  const resolvedSrc = useMarkdownPreviewImageSrc(src)
  return (
    <img
      {...props}
      src={resolvedSrc}
      alt={alt ?? ''}
      onClick={(event) => void onModifierClick?.(event, src)}
    />
  )
}

// Why: splitting a URL that holds a comma can only drop a srcset, never keep a local one.
function isExternalSrcSet(srcSet: string): boolean {
  return srcSet.split(',').every((candidate) => {
    const url = candidate.trim().split(/\s/)[0]
    return !url || isExternalUrl(url)
  })
}

// Why: a matching source replaces the <img> src, and its srcset resolves against the app page.
export function MarkdownPreviewPictureSource({
  node: _node,
  srcSet,
  ...props
}: React.ComponentProps<'source'> & ExtraProps): React.JSX.Element | null {
  const url = srcSet?.trim() ?? ''
  const single = !/\s/.test(url)
  const localUrl = single && !isExternalUrl(url) ? url : ''
  const resolvedSrc = useMarkdownPreviewImageSrc(localUrl)
  const shownSrcSet = localUrl ? resolvedSrc : single || isExternalSrcSet(url) ? srcSet : undefined
  return shownSrcSet ? <source {...props} srcSet={shownSrcSet} /> : null
}
