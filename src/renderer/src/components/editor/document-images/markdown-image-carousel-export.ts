import { documentResourceAccess } from '@/lib/files/access/local-file-access'
import type { MarkdownCarouselImage } from '../../../../../shared/markdown/markdown-carousel'
import {
  acquireLocalImageSrcLease,
  loadLocalImageSrc,
  type LocalImageRuntimeContext
} from './useLocalImageSrc'

export type MarkdownCarouselImageContext = {
  filePath: string
  imageUrls?: Readonly<Record<string, string>>
  runtimeContext?: LocalImageRuntimeContext | null
}

export const markdownImageCarouselExports = new WeakMap<
  Element,
  { images: readonly MarkdownCarouselImage[]; imageContext: MarkdownCarouselImageContext }
>()

const IMAGE_CAROUSEL_SELECTOR = '[data-orca-image-carousel]'

export async function expandMarkdownImageCarouselsForExport(
  subtree: Element,
  clone: Element,
  inlineBlobImage: (src: string) => Promise<string>
): Promise<void> {
  const carousels = subtree.querySelectorAll(IMAGE_CAROUSEL_SELECTOR)
  const copies = clone.querySelectorAll(IMAGE_CAROUSEL_SELECTOR)
  const doc = clone.ownerDocument

  for (let i = 0; i < copies.length; i += 1) {
    const carousel = carousels[i] ? markdownImageCarouselExports.get(carousels[i]) : undefined
    if (!carousel) {
      continue
    }

    const content = doc.createDocumentFragment()
    for (const image of carousel.images) {
      const src = await loadCarouselExportImage(image.src, carousel.imageContext, inlineBlobImage)
      const slide = doc.createElement('p')
      if (src) {
        const img = doc.createElement('img')
        img.src = src
        img.alt = image.alt
        if (image.title !== undefined) {
          img.title = image.title
        }
        slide.append(img)
      } else {
        slide.textContent = image.alt || image.src
      }
      content.append(slide)
    }
    copies[i]?.replaceChildren(content)
  }
}

const EXTERNAL_IMAGE_URL_PATTERN = /^https?:\/\//i
const MAPPED_IMAGE_URL_PATTERN =
  /^(?:https?:\/\/|blob:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i

/** Resolve a carousel slide source against document context; non-file editors only allow http(s) or safe mapped imageUrls. */
export function resolveDocumentCarouselSrc(
  rawSrc: string,
  { filePath, imageUrls }: Pick<MarkdownCarouselImageContext, 'filePath' | 'imageUrls'>
): string | null {
  if (filePath) {
    return rawSrc
  }
  if (imageUrls && Object.hasOwn(imageUrls, rawSrc)) {
    const mapped = imageUrls[rawSrc] ?? ''
    return MAPPED_IMAGE_URL_PATTERN.test(mapped) ? mapped : null
  }
  return EXTERNAL_IMAGE_URL_PATTERN.test(rawSrc) ? rawSrc : null
}

async function loadCarouselExportImage(
  rawSrc: string,
  { filePath, imageUrls, runtimeContext }: MarkdownCarouselImageContext,
  inlineBlobImage: (src: string) => Promise<string>
): Promise<string | null> {
  if (runtimeContext === null) {
    return null
  }

  const resolvedSrc = resolveDocumentCarouselSrc(rawSrc, { filePath, imageUrls })
  if (!resolvedSrc) {
    return null
  }
  const args = [
    resolvedSrc,
    filePath,
    undefined,
    runtimeContext,
    documentResourceAccess(filePath)
  ] as const
  const release = acquireLocalImageSrcLease(...args)
  try {
    const resolved = await loadLocalImageSrc(...args)
    return resolved?.startsWith('blob:') ? await inlineBlobImage(resolved) : resolved
  } finally {
    release?.()
  }
}
