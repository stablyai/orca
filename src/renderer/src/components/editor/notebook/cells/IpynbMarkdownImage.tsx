import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import {
  MarkdownPreviewImage,
  MarkdownPreviewPictureSource
} from '../../markdown-preview/render-tree/MarkdownPreviewImage'
import { MarkdownPreviewTable } from '../../markdown-preview/render-tree/MarkdownPreviewTable'
import { isExternalUrl } from '../../document-images/useLocalImageSrc'
import {
  reservedImageBoxStyle,
  type ImageBox
} from '@/components/editor/document-images/reserved-image-box'
import { observeIpynbImageVisibility } from './ipynb-image-visibility'
import {
  isIpynbAttachmentSrc,
  resolveIpynbAttachmentImageDataUri,
  sameIpynbAttachments
} from './ipynb-markdown-attachments'
import { IpynbMarkdownLink } from './IpynbMarkdownLink'

type Attachments = Record<string, unknown> | undefined
type ImageProps = React.ComponentProps<'img'> & ExtraProps

const IpynbCellAttachmentsContext = createContext<Attachments>(undefined)

/** Provides a markdown cell's attachments to its `attachment:` images. */
export function IpynbCellAttachments({
  attachments,
  children
}: {
  attachments: Attachments
  children: React.ReactNode
}): React.JSX.Element {
  // Why: every reparse rebuilds each cell's attachments. Keeping the old object while the content
  // is the same stops one cell's commit from re-rendering every attachment image in the notebook.
  // State from the previous render (not a ref) so the React Compiler can still optimize this.
  const [prev, setPrev] = useState({ seen: attachments, stable: attachments })
  let stable = prev.stable
  if (prev.seen !== attachments) {
    stable = sameIpynbAttachments(prev.stable, attachments) ? prev.stable : attachments
    setPrev({ seen: attachments, stable })
  }
  return <IpynbCellAttachmentsContext value={stable}>{children}</IpynbCellAttachmentsContext>
}

function IpynbAttachmentImage({
  src,
  alt,
  ...props
}: ImageProps & { src: string }): React.JSX.Element {
  const attachments = useContext(IpynbCellAttachmentsContext)
  // Why: attachment producers (JupyterLab, VS Code) store every mime as base64, SVG included.
  const dataUri = useMemo(
    () => resolveIpynbAttachmentImageDataUri(src, attachments),
    [src, attachments]
  )
  return <img {...props} src={dataUri} alt={alt ?? ''} />
}

function renderedImageBox(image: HTMLImageElement): ImageBox | undefined {
  const { offsetWidth: width, offsetHeight: height } = image
  const shown = image.hasAttribute('src') && image.complete && width > 0 && height > 0
  return shown ? { width, height } : undefined
}

function IpynbViewportLocalImage({
  style,
  onLoad,
  onError,
  ...props
}: ImageProps): React.JSX.Element {
  const [inViewport, setInViewport] = useState(() => typeof IntersectionObserver !== 'function')
  // Why: an unloaded image has no size, so the cells after it would jump as it scrolls out and
  // back. Its last box is held from unload until the source has loaded again.
  const [reservedBox, setReservedBox] = useState<ImageBox | undefined>(undefined)
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    const node = imgRef.current
    if (!node) {
      return
    }
    return observeIpynbImageVisibility(node, (isVisible) => {
      const box = renderedImageBox(node)
      if (box) {
        // An image that returns before it was unloaded fires no load event to release its box.
        setReservedBox(isVisible ? undefined : box)
      }
      setInViewport(isVisible)
    })
  }, [])

  return (
    <MarkdownPreviewImage
      {...props}
      ref={imgRef}
      src={inViewport ? props.src : undefined}
      style={reservedBox ? { ...style, ...reservedImageBoxStyle(reservedBox) } : style}
      onSourceFailed={() => setReservedBox(undefined)}
      onLoad={(event) => {
        setReservedBox(undefined)
        onLoad?.(event)
      }}
      onError={(event) => {
        setReservedBox(undefined)
        onError?.(event)
      }}
    />
  )
}

// Why: react-markdown passes its hast `node`; dropping it keeps it off the DOM <img>.
function IpynbMarkdownImage({ node: _node, ...props }: ImageProps): React.JSX.Element {
  // Why: only attachment: sources read the cell's attachments, so other images never re-render
  // when they change.
  if (isIpynbAttachmentSrc(props.src)) {
    return <IpynbAttachmentImage {...props} src={props.src} />
  }
  // Why: web images need no host, so an unresolved owner must not hide what notebooks always showed.
  if (props.src && isExternalUrl(props.src)) {
    return <img {...props} alt={props.alt ?? ''} />
  }
  return <IpynbViewportLocalImage {...props} />
}

// Why: a <source> has no box of its own, so it loads and unloads with the <img> that draws it.
function IpynbPictureSource(props: React.ComponentProps<'source'> & ExtraProps): React.JSX.Element {
  const [inViewport, setInViewport] = useState(() => typeof IntersectionObserver !== 'function')
  const ref = useRef<HTMLSourceElement | null>(null)
  useEffect(() => {
    const image = ref.current?.closest('picture')?.querySelector('img')
    return image ? observeIpynbImageVisibility(image, setInViewport) : undefined
  }, [])
  return (
    <MarkdownPreviewPictureSource
      {...props}
      ref={ref}
      srcSet={inViewport ? props.srcSet : undefined}
    />
  )
}

// Why: a stable component set, so edits don't rebuild the markdown pipeline or remount images.
export const IPYNB_MARKDOWN_CELL_COMPONENTS: Components = {
  img: IpynbMarkdownImage,
  source: IpynbPictureSource,
  a: IpynbMarkdownLink,
  table: MarkdownPreviewTable
}
