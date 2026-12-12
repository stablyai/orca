import { scanSameFileDefinitions } from './same-file-definition-scan'
import {
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText
} from './ast-editor-queries'
import {
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText,
  isIdentifierAtPosition
} from './tree-sitter-document-queries'
import { findDefaultExportInText, findDefinitionsInText } from './tree-sitter-runtime'

export const queries = {
  scanSameFileDefinitions,
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText,
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText,
  isIdentifierAtPosition,
  findDefaultExportInText,
  findDefinitionsInText
}

export type QueryName = keyof typeof queries
export type NavigationRequest = {
  id: number
  name: QueryName
  args: Parameters<(typeof queries)[QueryName]>
}
