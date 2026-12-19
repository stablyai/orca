import { scanBashVariable } from './bash-variable-definition'
import { scanSameFileDefinitions } from './same-file-definition-scan'
import { readModuleExports } from './ecmascript-module-exports'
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
import { findDefinitionsInText } from './tree-sitter-runtime'

export const queries = {
  scanBashVariable,
  scanSameFileDefinitions,
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText,
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText,
  isIdentifierAtPosition,
  findDefinitionsInText,
  readModuleExports
}

export type QueryName = keyof typeof queries
export type NavigationRequest = {
  id: number
  name: QueryName
  args: Parameters<(typeof queries)[QueryName]>
}
