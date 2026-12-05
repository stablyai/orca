import React, { createContext, useContext } from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  getMarkdownDocLinkAnchor,
  getMarkdownDocumentIndex,
  resolveMarkdownDocLink,
  type MarkdownDocumentIndex
} from '../../markdown/documents/markdown-doc-links'
import { useTranslate } from '@/i18n/use-translate'

const EMPTY_MARKDOWN_DOCUMENT_INDEX: MarkdownDocumentIndex = getMarkdownDocumentIndex([])

export const MarkdownPreviewDocumentIndexContext = createContext<MarkdownDocumentIndex>(
  EMPTY_MARKDOWN_DOCUMENT_INDEX
)

export function MarkdownPreviewDocLink({
  href,
  docLinkTarget,
  className,
  onOpenDocument,
  children,
  ...props
}: React.ComponentPropsWithoutRef<'a'> & {
  docLinkTarget: string
  onOpenDocument: (
    document: MarkdownDocument,
    options?: { anchor?: string | null }
  ) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const markdownDocumentIndex = useContext(MarkdownPreviewDocumentIndexContext)
  const resolution = resolveMarkdownDocLink(docLinkTarget, markdownDocumentIndex)
  const title =
    resolution.status === 'ambiguous'
      ? t('auto.components.editor.MarkdownPreview.docLinkAmbiguous', 'Document link is ambiguous')
      : t('auto.components.editor.MarkdownPreview.docLinkNotFound', 'Document not found')

  const handleDocLinkClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault()
    // Why: a resolved target can be a literal `#` filename, so the anchor is the resolver's heading.
    if (resolution.status === 'resolved') {
      void onOpenDocument(resolution.document, {
        anchor: getMarkdownDocLinkAnchor(resolution.heading)
      })
    }
  }

  return (
    <a
      {...props}
      href={href}
      className={`${className ?? ''} ${
        resolution.status === 'resolved' ? 'markdown-doc-link' : 'markdown-doc-link-broken'
      }`.trim()}
      title={resolution.status === 'resolved' ? undefined : title}
      onClick={handleDocLinkClick}
    >
      {children}
    </a>
  )
}
