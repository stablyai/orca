import { createContext, useContext, useMemo, useState } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { MarkdownPreviewImage } from '../../markdown-preview/render-tree/MarkdownPreviewImage'
import { isExternalUrl } from '../../document-images/useLocalImageSrc'
import { buildImageDataUri } from '../../../../../../shared/file-preview/image-data-uri'
import { ipynbMimeValueText } from '../outputs/ipynb-mime-value'
import {
  findIpynbAttachmentImage,
  isIpynbAttachmentSrc,
  sameIpynbAttachments
} from './ipynb-markdown-attachments'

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
  const attachment = findIpynbAttachmentImage(src, useContext(IpynbCellAttachmentsContext))
  const mime = attachment?.mime
  const value = attachment?.value
  // Why: attachment producers (JupyterLab, VS Code) store every mime as base64, SVG included.
  const dataUri = useMemo(
    () => buildImageDataUri(mime, ipynbMimeValueText(value)) ?? undefined,
    [mime, value]
  )
  return <img {...props} src={dataUri} alt={alt ?? ''} />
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
  return <MarkdownPreviewImage {...props} />
}

// Why: a stable component set, so edits don't rebuild the markdown pipeline or remount images.
export const IPYNB_MARKDOWN_CELL_COMPONENTS: Components = { img: IpynbMarkdownImage }
