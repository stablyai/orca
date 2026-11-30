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
  const resolvedDocument = resolution.status === 'resolved' ? resolution.document : null
  const title =
    resolution.status === 'ambiguous'
      ? t('auto.components.editor.MarkdownPreview.docLinkAmbiguous', 'Document link is ambiguous')
      : t('auto.components.editor.MarkdownPreview.docLinkNotFound', 'Document not found')

  const handleDocLinkClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault()
    if (resolvedDocument) {
      void onOpenDocument(resolvedDocument, {
        anchor: getMarkdownDocLinkAnchor(docLinkTarget)
      })
    }
  }

  return (
    <a
      {...props}
      href={href}
      className={`${className ?? ''} ${
        resolvedDocument ? 'markdown-doc-link' : 'markdown-doc-link-broken'
      }`.trim()}
      title={resolvedDocument ? undefined : title}
      onClick={handleDocLinkClick}
    >
      {children}
    </a>
  )
}
