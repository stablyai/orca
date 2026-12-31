import type { DocumentKind, DocumentOpener } from './document-opener-contract'

// Native file routes mount the shell page, whose sibling asks the shell to open the document.
export function useDocumentOpener(_kind: DocumentKind): DocumentOpener | null {
  return null
}
