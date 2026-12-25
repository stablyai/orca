import {
  hasUnsafeDocPreviewSegment,
  parseDocPreviewUrl
} from '../../../../../shared/document-preview/doc-preview-scheme'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import type { DocPreviewGrantHandle } from '@/lib/browser/documents/doc-preview-grants'
import { joinPath } from '@/lib/path'
import type { DocPreviewDocument } from './doc-preview-document-actions'

/** The document the guest is showing, which a link inside the preview can move off the tab's own file. Pass the `did-navigate` URL: the page can rewrite `getURL()`. */
export function resolveCommittedDocPreviewDocument(
  tabDocument: DocPreviewDocument,
  grant: DocPreviewGrantHandle | null,
  committedUrl: string
): DocPreviewDocument {
  const target = parseDocPreviewUrl(committedUrl)
  if (
    !grant ||
    target?.grantId !== grant.grantId ||
    // The protocol serves the entry document for the preview root.
    !target.relativePath ||
    !isHtmlFilePath(target.relativePath) ||
    hasUnsafeDocPreviewSegment(target.relativePath.split('/')) ||
    target.relativePath === grant.location.entryRelativePath.replace(/\\/g, '/')
  ) {
    return tabDocument
  }
  return {
    ...tabDocument,
    filePath: joinPath(grant.location.requestBase, target.relativePath),
    relativePath: target.relativePath
  }
}
