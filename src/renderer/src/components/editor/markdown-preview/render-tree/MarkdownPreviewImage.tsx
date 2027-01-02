import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import type { ExtraProps } from 'react-markdown'
import {
  isExternalUrl,
  useLocalImageSrc,
  useLocalImageSrcResult
} from '@/components/editor/document-images/useLocalImageSrc'
import {
  reservedImageBoxStyle,
  type ImageBox
} from '@/components/editor/document-images/reserved-image-box'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import type { MarkdownCarouselImageContext } from '../../document-images/markdown-image-carousel-export'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'

const MAX_IMAGE_SIZES = 512
const imageSizes = new Map<string, ImageBox & { inTable: boolean }>()

export type MarkdownPreviewImageContextValue = {
  imageContext: MarkdownCarouselImageContext
  /** The open document's own runtime, which its file links open on. */
  sourceRuntimeEnvironmentId?: string | null
  scrollCacheKey?: string
  onModifierClick?: (event: React.MouseEvent<HTMLImageElement>, src?: string) => boolean
}

export const MarkdownPreviewImageContext = createContext<MarkdownPreviewImageContextValue>({
  imageContext: { filePath: '' }
})

// Chromium reports an image it still holds as complete at once, so that image sizes itself.
function isImageAvailable(src: string): boolean {
  const image = new Image()
  image.src = src
  return image.complete
}

export function MarkdownPreviewImage({
  node,
  src,
  alt,
  onSourceFailed,
  ...props
}: React.ComponentProps<'img'> & ExtraProps & { onSourceFailed?: () => void }): React.JSX.Element {
  const { imageContext, scrollCacheKey, onModifierClick } = useContext(MarkdownPreviewImageContext)
  // Why: preview images come from document text, so main limits them to the document's roots.
  const { src: resolvedSrc, status } = useLocalImageSrcResult(
    src,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  // The first layout needs the saved size before the runtime owner (and image cache key) resolves.
  const sourceOffset = node?.position?.start.offset
  const sizeKey =
    scrollCacheKey && sourceOffset !== undefined && src && !isExternalUrl(src)
      ? `${scrollCacheKey}\0${sourceOffset}\0${src}`
      : undefined
  const waitingForOwner = sizeKey !== undefined && imageContext.runtimeContext === null
  const sourceFailed = Boolean(src) && status === 'failed' && !waitingForOwner
  const releaseFailedSource = useEffectEvent(() => {
    if (sizeKey) {
      imageSizes.delete(sizeKey)
    }
    onSourceFailed?.()
  })
  useEffect(() => {
    if (sourceFailed) {
      releaseFailedSource()
    }
  }, [sizeKey, sourceFailed])

  const loadedImage = useRef<{ sizeKey: string; element: HTMLImageElement } | null>(null)
  // The saved scroll offset belongs to the layout at unmount; natural sizes misjudge tables and SVGs.
  useLayoutEffect(
    () => () => {
      const loaded = loadedImage.current
      if (!loaded || loaded.element.naturalWidth === 0) {
        return
      }
      const { width, height } = loaded.element.getBoundingClientRect()
      if (width > 0 && height > 0) {
        const inTable = loaded.element.closest('table') !== null
        setWithLRU(imageSizes, loaded.sizeKey, { width, height, inTable }, MAX_IMAGE_SIZES)
      }
    },
    []
  )

  // A tab can outlive its cached blobs. Reserve their space before restoring the scroll offset.
  const [reserved, setReserved] = useState(() => {
    const box = sizeKey ? imageSizes.get(sizeKey) : undefined
    return box && !(resolvedSrc && isImageAvailable(resolvedSrc)) ? { sizeKey, box } : null
  })
  // A later reread of a failed source must not bring the space back.
  if (reserved && sourceFailed) {
    setReserved(null)
  }
  const reserve = reserved && reserved.sizeKey === sizeKey
  const box = reserve ? reservedImageBoxStyle(reserved.box) : null
  // An authored width follows the pane, but in a table it would widen the column until load.
  if (box && props.width != null && !reserved?.box.inTable) {
    box.width = undefined
  }
  return (
    <img
      {...props}
      src={resolvedSrc}
      alt={alt ?? ''}
      style={box ? { ...box, ...props.style } : props.style}
      onLoad={(event) => {
        loadedImage.current = sizeKey ? { sizeKey, element: event.currentTarget } : null
        setReserved(null)
        props.onLoad?.(event)
      }}
      onError={(event) => {
        loadedImage.current = null
        if (sizeKey) {
          imageSizes.delete(sizeKey)
        }
        setReserved(null)
        props.onError?.(event)
      }}
      onClick={(event) => void onModifierClick?.(event, src)}
    />
  )
}

function isExternalSrcSet(srcSet: string): boolean {
  let afterUrl = false
  return srcSet.split(/\s+/).every((word) => {
    // A comma inside a URL belongs to it; only one at its end or after a descriptor starts the next.
    const rest = afterUrl ? word.slice(word.indexOf(',') + 1 || word.length) : word
    const url = rest.replace(/^,+/, '')
    afterUrl = url ? !url.endsWith(',') : afterUrl && !word.includes(',')
    return !url || isExternalUrl(url)
  })
}

// Why: a matching source replaces the <img> src, and its srcset resolves against the app page.
export function MarkdownPreviewPictureSource({
  node: _node,
  srcSet,
  ...props
}: React.ComponentProps<'source'> & ExtraProps): React.JSX.Element {
  const { imageContext } = useContext(MarkdownPreviewImageContext)
  const url = srcSet?.trim() ?? ''
  const single = !/\s/.test(url)
  const localUrl = single && !isExternalUrl(url) ? url : ''
  const resolvedSrc = useLocalImageSrc(
    localUrl,
    imageContext.filePath,
    undefined,
    imageContext.runtimeContext,
    documentResourceAccess(imageContext.filePath)
  )
  const shownSrcSet = localUrl ? resolvedSrc : single || isExternalSrcSet(url) ? srcSet : undefined
  // Without a srcset the browser skips it and shows the <img>.
  return <source {...props} srcSet={shownSrcSet} />
}
